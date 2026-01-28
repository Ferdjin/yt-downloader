// DOM Elements
const urlInput = document.getElementById('url-input');
const pasteBtn = document.getElementById('paste-btn');
const analyzeBtn = document.getElementById('analyze-btn');
const errorMessage = document.getElementById('error-message');
const videoInfo = document.getElementById('video-info');
const videoThumbnail = document.getElementById('video-thumbnail');
const videoDuration = document.getElementById('video-duration');
const videoTitle = document.getElementById('video-title');
const videoChannel = document.getElementById('video-channel');
const videoViews = document.getElementById('video-views');
const formatOptions = document.getElementById('format-options');
const formatTabs = document.querySelectorAll('.format-tab');
const downloadProgress = document.getElementById('download-progress');
const progressText = downloadProgress.querySelector('.progress-text');

// State
let currentVideoInfo = null;
let selectedFormat = null;
let currentType = 'video';

// Event Listeners
pasteBtn.addEventListener('click', handlePaste);
analyzeBtn.addEventListener('click', handleAnalyze);
urlInput.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') handleAnalyze();
});

formatTabs.forEach(tab => {
    tab.addEventListener('click', () => {
        formatTabs.forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        currentType = tab.dataset.type;
        renderFormats();
    });
});

// Paste from clipboard
async function handlePaste() {
    try {
        const text = await navigator.clipboard.readText();
        urlInput.value = text;
        urlInput.focus();
    } catch (err) {
        showError('Unable to access clipboard');
    }
}

// Validate YouTube URL
function isValidYouTubeUrl(url) {
    const pattern = /^(https?:\/\/)?(www\.)?(youtube\.com\/(watch\?v=|shorts\/)|youtu\.be\/)[a-zA-Z0-9_-]{11}/;
    return pattern.test(url);
}

// Show error message
function showError(message) {
    errorMessage.textContent = message;
    setTimeout(() => {
        errorMessage.textContent = '';
    }, 5000);
}

// Format view count
function formatViewCount(count) {
    if (count >= 1000000) {
        return (count / 1000000).toFixed(1) + 'M views';
    } else if (count >= 1000) {
        return (count / 1000).toFixed(1) + 'K views';
    }
    return count + ' views';
}

// Format duration
function formatDuration(seconds) {
    if (!seconds) return '';
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;

    if (h > 0) {
        return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
    }
    return `${m}:${s.toString().padStart(2, '0')}`;
}

// Format file size
function formatFileSize(bytes) {
    if (bytes >= 1073741824) {
        return (bytes / 1073741824).toFixed(2) + ' GB';
    } else if (bytes >= 1048576) {
        return (bytes / 1048576).toFixed(2) + ' MB';
    } else if (bytes >= 1024) {
        return (bytes / 1024).toFixed(2) + ' KB';
    }
    return bytes + ' B';
}

// Analyze video
async function handleAnalyze() {
    const url = urlInput.value.trim();

    if (!url) {
        showError('Please enter a YouTube URL');
        return;
    }

    if (!isValidYouTubeUrl(url)) {
        showError('Please enter a valid YouTube URL');
        return;
    }

    // Show loading state
    analyzeBtn.classList.add('loading');
    analyzeBtn.disabled = true;
    videoInfo.classList.add('hidden');

    try {
        const response = await fetch(`/api/info?url=${encodeURIComponent(url)}`);
        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error || 'Failed to fetch video info');
        }

        currentVideoInfo = data;
        displayVideoInfo(data);
    } catch (err) {
        showError(err.message);
    } finally {
        analyzeBtn.classList.remove('loading');
        analyzeBtn.disabled = false;
    }
}

// Display video info
function displayVideoInfo(info) {
    videoThumbnail.src = info.thumbnail;
    videoDuration.textContent = formatDuration(info.duration);
    videoTitle.textContent = info.title;
    videoChannel.textContent = info.channel;
    videoViews.textContent = formatViewCount(info.view_count);

    videoInfo.classList.remove('hidden');
    currentType = 'video';
    formatTabs[0].classList.add('active');
    formatTabs[1].classList.remove('active');

    renderFormats();
}

// Render format options
function renderFormats() {
    formatOptions.innerHTML = '';
    selectedFormat = null;

    if (currentType === 'video') {
        const formats = currentVideoInfo.videoFormats || [];

        formats.forEach(format => {
            const card = createFormatCard(format.resolution, 'MP4', format.height);
            formatOptions.appendChild(card);
        });

        if (formats.length === 0) {
            const card = createFormatCard('Best', 'MP4', 'best');
            formatOptions.appendChild(card);
        }
    } else {
        const formats = currentVideoInfo.audioFormats || [];

        formats.forEach(format => {
            const card = createFormatCard(format.label, 'MP3', format.value);
            formatOptions.appendChild(card);
        });
    }

    // Add download button
    const downloadBtn = document.createElement('button');
    downloadBtn.className = 'download-btn';
    downloadBtn.disabled = true;
    downloadBtn.innerHTML = `
    <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M19 9H15V3H9V9H5L12 16L19 9ZM5 18V20H19V18H5Z" fill="currentColor"/>
    </svg>
    Select a format to download
  `;
    downloadBtn.addEventListener('click', handleDownload);

    const btnWrapper = document.createElement('div');
    btnWrapper.style.gridColumn = '1 / -1';
    btnWrapper.appendChild(downloadBtn);
    formatOptions.appendChild(btnWrapper);
}

// Create format card
function createFormatCard(quality, label, value) {
    const card = document.createElement('div');
    card.className = 'format-card';
    card.dataset.value = value;
    card.innerHTML = `
    <div class="format-quality">${quality}</div>
    <div class="format-label">${label}</div>
  `;

    card.addEventListener('click', () => {
        document.querySelectorAll('.format-card').forEach(c => c.classList.remove('selected'));
        card.classList.add('selected');
        selectedFormat = value;

        const downloadBtn = document.querySelector('.download-btn');
        downloadBtn.disabled = false;
        downloadBtn.innerHTML = `
      <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M19 9H15V3H9V9H5L12 16L19 9ZM5 18V20H19V18H5Z" fill="currentColor"/>
      </svg>
      Download ${currentType === 'video' ? quality : quality + ' Audio'}
    `;
    });

    return card;
}

// Update progress UI
function updateProgress(message, showSpinner = true) {
    const spinner = downloadProgress.querySelector('.progress-spinner');
    progressText.textContent = message;
    spinner.style.display = showSpinner ? 'block' : 'none';
}

// Handle download with progress
async function handleDownload() {
    if (!selectedFormat || !currentVideoInfo) return;

    const url = urlInput.value.trim();
    const downloadBtn = document.querySelector('.download-btn');

    // Show progress modal
    downloadProgress.classList.remove('hidden');
    downloadBtn.disabled = true;
    updateProgress('Preparing download...');

    const params = new URLSearchParams({
        url: url,
        type: currentType,
        format: selectedFormat
    });

    try {
        // Use SSE for progress updates
        const eventSource = new EventSource(`/api/download-progress?${params.toString()}`);

        eventSource.onmessage = (event) => {
            let data;
            try {
                data = JSON.parse(event.data);
            } catch (e) {
                console.error('Failed to parse SSE message:', e);
                return;
            }

            switch (data.status) {
                case 'info':
                    updateProgress(data.message);
                    break;

                case 'preparing':
                    updateProgress(`Preparing: ${data.title?.substring(0, 40)}...`);
                    break;

                case 'downloading':
                    if (data.percent) {
                        updateProgress(`Downloading: ${data.percent} • ${data.speed || ''} • ETA: ${data.eta || 'calculating...'}`);
                    } else {
                        updateProgress(data.message);
                    }
                    break;

                case 'merging':
                    updateProgress('Merging video and audio...');
                    break;

                case 'extracting':
                    updateProgress('Extracting audio...');
                    break;

                case 'ready':
                    eventSource.close();
                    updateProgress(`Ready! ${formatFileSize(data.size)} - Starting download...`);

                    // Trigger file download
                    setTimeout(() => {
                        const link = document.createElement('a');
                        link.href = `/api/serve/${data.downloadId}`;
                        link.download = data.filename;
                        document.body.appendChild(link);
                        link.click();
                        document.body.removeChild(link);

                        // Hide progress after short delay
                        setTimeout(() => {
                            downloadProgress.classList.add('hidden');
                            downloadBtn.disabled = false;
                        }, 2000);
                    }, 500);
                    break;

                case 'error':
                    eventSource.close();
                    showError('Download failed: ' + data.message);
                    downloadProgress.classList.add('hidden');
                    downloadBtn.disabled = false;
                    break;
            }
        };

        eventSource.onerror = () => {
            eventSource.close();
            showError('Connection lost. Please try again.');
            downloadProgress.classList.add('hidden');
            downloadBtn.disabled = false;
        };

    } catch (err) {
        showError('Download failed: ' + err.message);
        downloadProgress.classList.add('hidden');
        downloadBtn.disabled = false;
    }
}
