function normalizeDownloadFilename(fileName) {
    const normalized = fileName.replace(/\\/g, '/');

    if (!normalized || normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized) ||
        normalized.split('/').some((part) => part === '.' || part === '..')) {
        throw new Error('The download filename must be a relative path inside Chrome\'s Downloads folder.');
    }

    return normalized;
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (!request.url || !request.fileName) {
        sendResponse({ ok: false, error: 'Missing image URL or filename.' });
        return;
    }

    let filename;
    try {
        filename = normalizeDownloadFilename(request.fileName);
    } catch (error) {
        console.error('Invalid download filename:', error);
        sendResponse({ ok: false, error: error.message });
        return;
    }

    chrome.downloads.download({
        url: request.url,
        filename,
        saveAs: Boolean(request.showSaveAs),
        conflictAction: 'uniquify'
    }, (downloadId) => {
        if (chrome.runtime.lastError) {
            console.error('Download failed:', chrome.runtime.lastError.message);
            sendResponse({ ok: false, error: chrome.runtime.lastError.message });
            return;
        }

        console.log('Download started:', { downloadId, filename });
        sendResponse({ ok: true, downloadId, filename });
    });

    // Keep the message channel open until chrome.downloads.download responds.
    return true;
});
