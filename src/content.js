console.log('Twitter Image Downloader content script loaded');

const DEFAULT_DOWNLOAD_OPTIONS = {
    showSaveAs: false,
    fileNameFormat: 'Twitter/<year>-<month>_<userid>_<tweetid>_<imageindex>.<ext>'
};

const DOWNLOAD_BUTTON_STYLE_ID = 'twitter-image-download-button-style';

function ensureDownloadButtonStyles() {
    if (document.getElementById(DOWNLOAD_BUTTON_STYLE_ID)) return;

    const style = document.createElement('style');
    style.id = DOWNLOAD_BUTTON_STYLE_ID;
    style.textContent = `
        .twitter-image-download-btn {
            position: relative;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            inline-size: 20px;
            block-size: 20px;
            margin: 0 7px;
            padding: 0;
            border: 0;
            border-radius: 9999px;
            background: transparent;
            color: rgb(83, 100, 113);
            cursor: pointer;
        }

        .twitter-image-download-btn::before {
            position: absolute;
            inset: -7px;
            border-radius: inherit;
            background: transparent;
            content: "";
            transition: background-color 150ms ease;
        }

        .twitter-image-download-btn:hover::before {
            background: rgba(29, 155, 240, 0.1);
        }

        .twitter-image-download-btn:focus-visible::before {
            outline: 2px solid rgb(29, 155, 240);
            outline-offset: 2px;
        }

        .twitter-image-download-btn:active::before {
            background: rgba(29, 155, 240, 0.18);
        }

        .twitter-image-download-btn svg {
            position: relative;
            inline-size: 18px;
            block-size: 18px;
            fill: none;
            pointer-events: none;
            stroke: currentColor;
            stroke-linecap: round;
            stroke-linejoin: round;
            stroke-width: 1.5;
        }
    `;
    document.head.appendChild(style);
}

function getMediaImages(tweet) {
    return Array.from(tweet.querySelectorAll('img[src*="pbs.twimg.com/media"]'));
}

function getOriginalImageUrl(sourceUrl) {
    const url = new URL(sourceUrl);
    url.searchParams.set('name', 'orig');
    return url.toString();
}

function requestDownload(request) {
    return new Promise((resolve, reject) => {
        chrome.runtime.sendMessage(request, (response) => {
            if (chrome.runtime.lastError) {
                reject(new Error(chrome.runtime.lastError.message));
                return;
            }

            if (!response?.ok) {
                reject(new Error(response?.error || 'Unable to start the download.'));
                return;
            }

            resolve(response);
        });
    });
}

async function downloadImages(images) {
    const options = await new Promise((resolve) => chrome.storage.sync.get(DEFAULT_DOWNLOAD_OPTIONS, resolve));

    // Start downloads one at a time, preserving the media order exposed by X.
    for (let index = 0; index < images.length; index += 1) {
        const image = images[index];
        const originalUrl = getOriginalImageUrl(image.src);
        const fileName = formatFileName(options.fileNameFormat, image, originalUrl, index);

        try {
            await requestDownload({
                url: originalUrl,
                fileName,
                showSaveAs: options.showSaveAs
            });
        } catch (error) {
            console.error('Unable to download image:', { originalUrl, fileName, error });
            break;
        }
    }
}

function addDownloadButtonToTweet(tweet) {
    const images = getMediaImages(tweet);
    if (images.length === 0) return false;

    const actionBar = tweet.querySelector('div[role="group"]');
    if (!actionBar || actionBar.querySelector('.twitter-image-download-btn')) return false;

    ensureDownloadButtonStyles();
    const button = document.createElement('button');
    const label = getDownloadLabel();
    button.type = 'button';
    button.setAttribute('aria-label', label);
    button.title = label;
    button.className = 'twitter-image-download-btn';
    button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v11"></path><path d="m8 10 4 4 4-4"></path><path d="M5 17v3h14v-3"></path></svg>';

    button.addEventListener('click', (event) => {
        event.stopPropagation();
        event.preventDefault();
        void downloadImages(images);
    });

    actionBar.appendChild(button);
    tweet.setAttribute('data-download-button', 'true');
    return true;
}

function addDownloadButton(retryCount = 0) {
    const tweets = document.querySelectorAll('article[data-testid="tweet"]:not([data-download-button])');
    let addedButtons = false;

    tweets.forEach((tweet) => {
        if (addDownloadButtonToTweet(tweet)) {
            addedButtons = true;
        }
    });

    if (!addedButtons && retryCount < 5) {
        setTimeout(() => addDownloadButton(retryCount + 1), 1000);
    }
}

function observeChanges() {
    const observer = new MutationObserver((mutationsList) => {
        for (const mutation of mutationsList) {
            if (mutation.type !== 'childList') continue;

            for (const node of mutation.addedNodes) {
                if (node.nodeType === Node.ELEMENT_NODE &&
                    (node.matches('article[data-testid="tweet"]') || node.querySelector('article[data-testid="tweet"]'))) {
                    addDownloadButton();
                    return;
                }
            }
        }
    });

    observer.observe(document.body, { childList: true, subtree: true });
}

function checkVisibleTweets() {
    const tweets = document.querySelectorAll('article[data-testid="tweet"]:not([data-download-button])');
    tweets.forEach((tweet) => {
        if (isElementInViewport(tweet)) {
            addDownloadButtonToTweet(tweet);
        }
    });
}

function isElementInViewport(element) {
    const rect = element.getBoundingClientRect();
    return rect.top >= 0 &&
        rect.left >= 0 &&
        rect.bottom <= (window.innerHeight || document.documentElement.clientHeight) &&
        rect.right <= (window.innerWidth || document.documentElement.clientWidth);
}

function debounce(func, wait) {
    let timeout;
    return function debounced(...args) {
        clearTimeout(timeout);
        timeout = setTimeout(() => func(...args), wait);
    };
}

function formatFileName(format, image, url, imageIndex) {
    const now = new Date();
    const tweetContainer = image.closest('article');
    let userId = 'unknown';
    let tweetId = 'unknown';

    if (tweetContainer) {
        const userLink = tweetContainer.querySelector('a[role="link"][href^="/"]');
        if (userLink) {
            userId = userLink.href.split('/').pop();
        }

        const timeElement = tweetContainer.querySelector('time');
        const tweetLink = timeElement?.closest('a');
        if (tweetLink) {
            tweetId = tweetLink.href.split('/').pop();
        }
    }

    const ext = new URL(url).searchParams.get('format') || 'jpg';
    const replacements = {
        '<userid>': userId,
        '<tweetid>': tweetId,
        '<imageindex>': imageIndex,
        '<ext>': ext,
        '<year>': now.getFullYear(),
        '<month>': (now.getMonth() + 1).toString().padStart(2, '0'),
        '<day>': now.getDate().toString().padStart(2, '0'),
        '<dlh>': now.getHours().toString().padStart(2, '0'),
        '<dlm>': now.getMinutes().toString().padStart(2, '0'),
        '<dls>': now.getSeconds().toString().padStart(2, '0')
    };

    let fileName = format;
    for (const [key, value] of Object.entries(replacements)) {
        fileName = fileName.replace(new RegExp(key, 'g'), value);
    }

    if (!fileName.toLowerCase().endsWith(`.${ext.toLowerCase()}`)) {
        fileName += `.${ext}`;
    }

    return fileName;
}

function getDownloadLabel() {
    const language = navigator.language || navigator.userLanguage;
    return language.startsWith('zh') ? '下载原图' : 'Download original images';
}

addDownloadButton();
observeChanges();
window.addEventListener('scroll', debounce(() => {
    addDownloadButton();
    checkVisibleTweets();
}, 300));
