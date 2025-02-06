// 存储下载请求的文件名映射
const downloadFileNames = new Map();

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.url && request.fileName) {
        console.log('background收到下载请求:', request);
        
        // 确保文件名中的目录分隔符是正确的
        const fileName = request.fileName.replace(/\//g, '\\');
        
        const downloadOptions = {
            url: request.url,
            filename: fileName,
            saveAs: request.showSaveAs,
            conflictAction: 'uniquify'
        };
        
        console.log('下载选项:', downloadOptions);
        
        // 启动下载并记录文件名
        chrome.downloads.download(downloadOptions, (downloadId) => {
            if (chrome.runtime.lastError) {
                console.error("下载失败:", chrome.runtime.lastError);
            } else {
                console.log("下载已启动, ID:", downloadId);
                // 保存这个下载ID对应的预期文件名
                downloadFileNames.set(downloadId, fileName);
            }
        });
    }
});

// 监听文件名确定事件
chrome.downloads.onDeterminingFilename.addListener((downloadItem, suggest) => {
    console.log('正在确定文件名:', downloadItem);
    
    // 检查是否有预期的文件名
    const expectedFileName = downloadFileNames.get(downloadItem.id);
    if (expectedFileName) {
        console.log('使用预期文件名:', expectedFileName);
        suggest({
            filename: expectedFileName,
            conflictAction: 'uniquify'
        });
        // 清理存储的文件名
        downloadFileNames.delete(downloadItem.id);
    } else {
        // 如果没有预期文件名，使用默认行为
        suggest();
    }
    
    return true; // 保持事件监听器
});

// 监听下载完成事件，清理未使用的文件名记录
chrome.downloads.onChanged.addListener((delta) => {
    if (delta.state && (delta.state.current === 'complete' || delta.state.current === 'interrupted')) {
        downloadFileNames.delete(delta.id);
    }
});