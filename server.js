const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { exec, spawn } = require('child_process');
const { promisify } = require('util');

const execAsync = promisify(exec);
const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Validate YouTube URL
function isValidYouTubeUrl(url) {
    const pattern = /^(https?:\/\/)?(www\.)?(youtube\.com\/(watch\?v=|shorts\/)|youtu\.be\/)[a-zA-Z0-9_-]{11}/;
    return pattern.test(url);
}

// Get video info
app.get('/api/info', async (req, res) => {
    const { url } = req.query;

    if (!url) {
        return res.status(400).json({ error: 'URL is required' });
    }

    if (!isValidYouTubeUrl(url)) {
        return res.status(400).json({ error: 'Invalid YouTube URL' });
    }

    try {
        // Use spawn to avoid command injection
        const info = await new Promise((resolve, reject) => {
            const ytdlp = spawn('yt-dlp', [
                '--dump-json',
                '--no-playlist',

                '--extractor-retries', '3',
                url
            ]);
            let stdout = '';
            let stderr = '';

            ytdlp.stdout.on('data', (data) => { stdout += data; });
            ytdlp.stderr.on('data', (data) => { stderr += data; });

            ytdlp.on('close', (code) => {
                if (code === 0) {
                    try {
                        resolve(JSON.parse(stdout));
                    } catch (e) {
                        reject(new Error('Failed to parse video info'));
                    }
                } else {
                    reject(new Error(stderr || 'yt-dlp failed'));
                }
            });
            ytdlp.on('error', reject);
        });

        const info_data = info;
        const heights = new Set();

        for (const format of info.formats || []) {
            if (format.vcodec && format.vcodec !== 'none' && format.height) {
                heights.add(format.height);
            }
        }

        const sortedHeights = Array.from(heights).sort((a, b) => b - a);
        const videoFormats = sortedHeights.slice(0, 6).map(h => ({
            resolution: `${h}p`,
            height: h
        }));

        res.json({
            title: info.title,
            thumbnail: info.thumbnail,
            duration: info.duration,
            duration_string: info.duration_string,
            channel: info.channel,
            view_count: info.view_count,
            videoFormats: videoFormats,
            audioFormats: [
                { label: 'Best Quality', value: 'best' },
                { label: 'Medium (192k)', value: '192' },
                { label: 'Small (128k)', value: '128' }
            ]
        });
    } catch (error) {
        console.error('Error fetching video info:', error);
        res.status(500).json({ error: 'Failed to fetch video information. Make sure yt-dlp is installed and updated.' });
    }
});

// Download with progress (Server-Sent Events)
app.get('/api/download-progress', async (req, res) => {
    const { url, format, type } = req.query;

    if (!url || !isValidYouTubeUrl(url)) {
        return res.status(400).json({ error: 'Valid YouTube URL is required' });
    }

    // Set up SSE
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    const sendProgress = (data) => {
        res.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    const tempDir = path.join(os.tmpdir(), 'yt-downloader-' + Date.now());
    fs.mkdirSync(tempDir, { recursive: true });

    // Track spawned process for cleanup on abort
    let ytdlpProcess = null;
    let downloadCompleted = false; // Flag to prevent cleanup after successful download

    // Handle client disconnect - cleanup resources ONLY if download didn't complete
    req.on('close', () => {
        if (!downloadCompleted) {
            console.log('Client disconnected before download completed, cleaning up...');
            if (ytdlpProcess && !ytdlpProcess.killed) {
                ytdlpProcess.kill('SIGTERM');
            }
            if (fs.existsSync(tempDir)) {
                fs.rmSync(tempDir, { recursive: true, force: true });
            }
        }
    });

    try {
        // Get video info using spawn to avoid command injection
        sendProgress({ status: 'info', message: 'Fetching video info...' });

        const info = await new Promise((resolve, reject) => {
            const ytdlp = spawn('yt-dlp', [
                '--dump-json',
                '--no-playlist',

                '--extractor-retries', '3',
                url
            ]);
            let stdout = '';
            let stderr = '';

            ytdlp.stdout.on('data', (data) => { stdout += data; });
            ytdlp.stderr.on('data', (data) => { stderr += data; });

            ytdlp.on('close', (code) => {
                if (code === 0) {
                    try {
                        resolve(JSON.parse(stdout));
                    } catch (e) {
                        reject(new Error('Failed to parse video info'));
                    }
                } else {
                    reject(new Error(stderr || 'yt-dlp failed'));
                }
            });
            ytdlp.on('error', reject);
        });

        const sanitizedTitle = info.title
            .replace(/[<>:"/\\|?*]/g, '')
            .replace(/\s+/g, '_')
            .substring(0, 100);

        let formatArgs = [];
        let outputExt = 'mp4';
        const outputFile = path.join(tempDir, `video.%(ext)s`);

        if (type === 'audio') {
            formatArgs = ['-x', '--audio-format', 'mp3', '--audio-quality', '0'];
            outputExt = 'mp3';
        } else {
            const height = parseInt(format) || 1080;
            formatArgs = ['-S', `height:${height}`, '--merge-output-format', 'mp4'];
            outputExt = 'mp4';
        }

        sendProgress({ status: 'preparing', message: 'Starting download...', title: info.title });

        // Spawn yt-dlp with progress
        ytdlpProcess = spawn('yt-dlp', [
            ...formatArgs,
            '--newline',
            '--progress',

            '--extractor-retries', '3',
            '-o', outputFile,
            '--no-playlist',
            url
        ]);
        const ytdlp = ytdlpProcess;

        let lastProgress = '';
        let stderrBuffer = '';
        let currentPhase = 'video'; // Track if we're downloading video or audio
        let videoComplete = false;

        ytdlp.stdout.on('data', (data) => {
            const output = data.toString().trim();
            const lines = output.split('\n');

            for (const line of lines) {
                // Check for phase indicators in stdout
                if (line.includes('Merging')) {
                    sendProgress({ status: 'merging', message: 'Merging video and audio...' });
                } else if (line.includes('Extracting audio')) {
                    sendProgress({ status: 'extracting', message: 'Extracting audio...' });
                } else if (line.includes('Deleting original file')) {
                    sendProgress({ status: 'finalizing', message: 'Finalizing...' });
                }
            }
        });

        ytdlp.stderr.on('data', (data) => {
            const output = data.toString().trim();
            stderrBuffer += output + '\n';
            const lines = output.split('\n');

            for (const line of lines) {
                // Detect phase changes
                if (line.includes('Downloading video')) {
                    currentPhase = 'video';
                    videoComplete = false;
                } else if (line.includes('Downloading audio')) {
                    currentPhase = 'audio';
                    videoComplete = true;
                }

                // Parse progress: [download]  45.2% of  125.50MiB at  2.50MiB/s ETA 00:25
                const progressMatch = line.match(/\[download\]\s+([\d.]+)%\s+of\s+([\S]+)\s+at\s+([\S]+)\s+ETA\s+([\S]+)/);
                if (progressMatch) {
                    const percent = progressMatch[1] + '%';
                    const size = progressMatch[2];
                    const speed = progressMatch[3];
                    const eta = progressMatch[4];

                    const phaseLabel = type === 'audio' ? '' : (videoComplete && currentPhase === 'audio' ? ' (audio)' : ' (video)');

                    if (percent !== lastProgress || currentPhase !== lastProgress.phase) {
                        lastProgress = { percent, phase: currentPhase };
                        sendProgress({
                            status: 'downloading',
                            percent: percent,
                            speed: speed,
                            eta: eta,
                            phase: currentPhase,
                            message: `Downloading${phaseLabel}: ${percent} at ${speed} (ETA: ${eta})`
                        });
                    }
                } else if (line.includes('[Merger]') || line.includes('Merging')) {
                    sendProgress({ status: 'merging', message: 'Merging video and audio...' });
                } else if (line.includes('[ExtractAudio]')) {
                    sendProgress({ status: 'extracting', message: 'Extracting audio...' });
                }
            }
        });

        // Wait for completion
        await new Promise((resolve, reject) => {
            ytdlp.on('close', (code) => {
                if (code === 0) {
                    resolve();
                } else {
                    const errorMsg = stderrBuffer.trim() || `yt-dlp exited with code ${code}`;
                    reject(new Error(errorMsg));
                }
            });
            ytdlp.on('error', reject);
        });

        // Find downloaded file - look for the final merged/converted file
        const files = fs.readdirSync(tempDir);
        if (files.length === 0) {
            throw new Error('Download produced no files');
        }

        // Filter to find the actual output file (not intermediate files like .part, .f397.mp4, etc.)
        const expectedExt = type === 'audio' ? '.mp3' : '.mp4';
        let outputFileName = files.find(f =>
            f.endsWith(expectedExt) &&
            !f.includes('.f') &&
            !f.endsWith('.part')
        );

        // Fallback: pick the largest file if no exact match
        if (!outputFileName) {
            outputFileName = files
                .filter(f => !f.endsWith('.part'))
                .sort((a, b) => {
                    const sizeA = fs.statSync(path.join(tempDir, a)).size;
                    const sizeB = fs.statSync(path.join(tempDir, b)).size;
                    return sizeB - sizeA;
                })[0];
        }

        if (!outputFileName) {
            throw new Error('Could not find downloaded file');
        }

        const downloadedFile = path.join(tempDir, outputFileName);
        const fileStats = fs.statSync(downloadedFile);
        const actualExt = path.extname(outputFileName).slice(1) || outputExt;

        // Store file info for subsequent download
        const downloadId = Date.now().toString(36) + Math.random().toString(36).substring(2, 7);
        global.pendingDownloads = global.pendingDownloads || {};
        global.pendingDownloads[downloadId] = {
            path: downloadedFile,
            filename: `${sanitizedTitle}.${actualExt}`,
            type: type,
            size: fileStats.size,
            tempDir: tempDir,
            createdAt: Date.now()
        };

        // Clean up old pending downloads (older than 10 minutes)
        const now = Date.now();
        for (const [id, download] of Object.entries(global.pendingDownloads)) {
            if (now - download.createdAt > 600000) {
                if (fs.existsSync(download.tempDir)) {
                    fs.rmSync(download.tempDir, { recursive: true, force: true });
                }
                delete global.pendingDownloads[id];
            }
        }

        // Mark download as completed to prevent cleanup on SSE close
        downloadCompleted = true;

        sendProgress({
            status: 'ready',
            downloadId: downloadId,
            filename: `${sanitizedTitle}.${actualExt}`,
            size: fileStats.size,
            message: 'Ready to download!'
        });

        res.end();

    } catch (error) {
        console.error('Download error:', error);
        sendProgress({ status: 'error', message: error.message });

        if (fs.existsSync(tempDir)) {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
        res.end();
    }
});

// Serve the prepared file
app.get('/api/serve/:downloadId', (req, res) => {
    const { downloadId } = req.params;
    console.log('Serve request for downloadId:', downloadId);
    console.log('Available downloads:', Object.keys(global.pendingDownloads || {}));

    const download = global.pendingDownloads?.[downloadId];

    if (!download) {
        console.error('Download not found in pendingDownloads');
        return res.status(404).json({ error: 'Download not found or expired' });
    }

    if (!fs.existsSync(download.path)) {
        console.error('File does not exist:', download.path);
        return res.status(404).json({ error: 'File not found on disk' });
    }

    console.log('Serving file:', download.path, 'Size:', download.size);

    res.setHeader('Content-Disposition', `attachment; filename="${download.filename}"`);
    res.setHeader('Content-Type', download.type === 'audio' ? 'audio/mpeg' : 'video/mp4');
    res.setHeader('Content-Length', download.size);

    const readStream = fs.createReadStream(download.path);
    readStream.pipe(res);

    readStream.on('end', () => {
        // Clean up
        if (fs.existsSync(download.tempDir)) {
            fs.rmSync(download.tempDir, { recursive: true, force: true });
        }
        delete global.pendingDownloads[downloadId];
        console.log('File served and cleaned up:', download.filename);
    });

    readStream.on('error', (err) => {
        console.error('Stream error:', err);
        if (!res.headersSent) {
            res.status(500).json({ error: 'Download failed' });
        }
    });
});

app.listen(PORT, () => {
    console.log(`🎬 YT Downloader running at http://localhost:${PORT}`);
});
