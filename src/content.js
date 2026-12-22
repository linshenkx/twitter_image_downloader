console.log('Twitter Image Downloader content script loaded');

const DEFAULT_DOWNLOAD_OPTIONS = {
    showSaveAs: false,
    fileNameFormat: 'Twitter/<year>-<month>_<userid>_<tweetid>_<imageindex>.<ext>'
};
const MEDIA_IMG_SELECTOR = 'img[src*="pbs.twimg.com/media"]';
const LEGACY_VIEWER_SELECTOR = '[data-testid="swipe-to-dismiss"]';
const ENGAGEMENT_ACTION_SELECTOR = '[data-engagement-action], [data-testid="reply"], [data-testid="retweet"], [data-testid="like"], [data-testid="unlike"]';
const NON_USER_PATH_SEGMENTS = new Set([
    'i', 'home', 'explore', 'search', 'notifications', 'messages',
    'compose', 'settings', 'hashtag', 'intent', 'login', 'logout', 'signup'
]);

let scanTimer = null;

function getMediaImages(tweet) {
    return Array.from(tweet.querySelectorAll(MEDIA_IMG_SELECTOR));
}

function isNestedQuotedArticle(article) {
    if (!article) return false;
    if (article.parentElement?.closest?.('article')) return true;
    if (article.closest?.('[data-slot="embedded-tweet-frame"]')) return true;
    return false;
}

function getTweetElements() {
    return Array.from(document.querySelectorAll('article')).filter((article) => !isNestedQuotedArticle(article));
}

function getTweetActionBar(tweet) {
    const queriedGroups = tweet.querySelectorAll
        ? Array.from(tweet.querySelectorAll('div[role="group"]'))
        : [];
    const groups = queriedGroups.filter((group) =>
        typeof group?.getAttribute === 'function' && group.getAttribute('role') === 'group'
    );

    if (groups.length === 0) {
        return tweet.querySelector ? tweet.querySelector('div[role="group"]') : null;
    }

    const ownGroups = groups.filter((group) => {
        if (!group.closest) return true;
        return group.closest('article') === tweet;
    });
    const candidates = ownGroups.length > 0 ? ownGroups : groups;

    const engagementGroup = candidates.find((group) =>
        Boolean(group.querySelector?.(ENGAGEMENT_ACTION_SELECTOR))
    );

    return engagementGroup || candidates[candidates.length - 1] || null;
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

async function downloadImages(images, startIndex = 0) {
    const options = await new Promise((resolve) => chrome.storage.sync.get(DEFAULT_DOWNLOAD_OPTIONS, resolve));

    // Start downloads one at a time, preserving the media order exposed by X.
    for (let index = 0; index < images.length; index += 1) {
        const image = images[index];
        const originalUrl = getOriginalImageUrl(image.src);
        const fileName = formatFileName(options.fileNameFormat, image, originalUrl, startIndex + index);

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

function getDownloadIconMarkup() {
    return '<svg aria-hidden="true" fill="none" height="20" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" viewBox="0 0 24 24" width="20"><path d="M12 3v11"></path><path d="m8 10 4 4 4-4"></path><path d="M5 17v3h14v-3"></path></svg>';
}

function addDownloadButtonToTweet(tweet) {
    const images = getMediaImages(tweet);
    if (images.length === 0) return false;

    const actionBar = getTweetActionBar(tweet);
    if (!actionBar || actionBar.querySelector('.twitter-image-download-btn')) return false;

    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-label', getDownloadLabel());
    button.title = getDownloadLabel();
    button.className = 'twitter-image-download-btn';
    button.innerHTML = `${getDownloadIconMarkup()}<span>${getButtonText()}</span>`;
    button.style.cssText = `
        display: inline-flex;
        align-items: center;
        justify-content: center;
        block-size: 26px;
        gap: 4px;
        inline-size: auto;
        margin: 0;
        padding: 0 8px;
        border: 1px solid rgba(29, 155, 240, 0.35);
        border-radius: 9999px;
        background: rgba(29, 155, 240, 0.08);
        color: rgb(29, 155, 240);
        cursor: pointer;
        font-family: inherit;
        font-size: 13px;
        line-height: 20px;
        white-space: nowrap;
    `;

    button.addEventListener('click', (event) => {
        event.stopPropagation();
        event.preventDefault();
        const currentImages = getMediaImages(tweet);
        void downloadImages(currentImages.length > 0 ? currentImages : images);
    });

    const actionItem = document.createElement('div');
    actionItem.className = 'twitter-image-download-action-item';
    actionItem.style.cssText = 'display: flex; align-self: center; align-items: center; flex: 0 0 auto; order: 99; block-size: 26px; margin-inline-start: 16px;';
    actionItem.appendChild(button);

    // Keep X's native trailing control as actionBar.lastElementChild so other X extensions
    // that clone the last button/group do not clone our pill; `order: 99` keeps it visually trailing.
    const trailingAnchor = actionBar.children && actionBar.children.length >= 2
        ? actionBar.lastElementChild
        : null;
    if (trailingAnchor && typeof actionBar.insertBefore === 'function') {
        actionBar.insertBefore(actionItem, trailingAnchor);
    } else {
        actionBar.appendChild(actionItem);
    }
    tweet.setAttribute('data-download-button', 'true');
    return true;
}

function getViewerImageIndex() {
    const match = window.location.pathname.match(/\/photo\/(\d+)/);
    return match ? Math.max(0, Number.parseInt(match[1], 10) - 1) : 0;
}

function getViewerMediaImages(viewer, legacy = false) {
    if (!viewer) return [];

    if (viewer.querySelectorAll) {
        const images = Array.from(viewer.querySelectorAll(MEDIA_IMG_SELECTOR));
        const filtered = legacy
            ? images
            : images.filter((image) => !image.closest?.('article'));
        if (filtered.length > 0) {
            return filtered;
        }
    }

    const singleImage = viewer.querySelector?.(MEDIA_IMG_SELECTOR) || null;
    if (!singleImage) return [];
    if (!legacy && singleImage.closest?.('article')) return [];
    return [singleImage];
}

function getActiveViewerImage(viewer, legacy = false) {
    if (!viewer) return null;

    if (viewer.querySelectorAll) {
        const slideItems = Array.from(viewer.querySelectorAll('[role="listitem"]'))
            .filter((item) => legacy || !item.closest?.('article'));

        if (slideItems.length > 0) {
            const activeSlide = slideItems.find((item) =>
                item.getAttribute?.('aria-hidden') !== 'true' && !item.inert
            );
            const activeSlideImage = activeSlide?.querySelector?.(MEDIA_IMG_SELECTOR);
            if (activeSlideImage) {
                return activeSlideImage;
            }
        }
    }

    const images = getViewerMediaImages(viewer, legacy);
    if (images.length === 0) return null;
    if (images.length === 1) return images[0];

    const index = getViewerImageIndex();
    return images[index] || images[0];
}

function findViewerContainer() {
    const legacyViewer = document.querySelector(LEGACY_VIEWER_SELECTOR);
    if (legacyViewer) {
        return { viewer: legacyViewer, legacy: true };
    }

    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]'));
    for (let index = dialogs.length - 1; index >= 0; index -= 1) {
        const dialog = dialogs[index];
        if (getViewerMediaImages(dialog, false).length > 0) {
            return { viewer: dialog, legacy: false };
        }
    }

    return null;
}

function addDownloadButtonToViewer() {
    const match = findViewerContainer();
    if (!match) return false;

    const { viewer, legacy } = match;
    if (viewer.querySelector('.twitter-image-viewer-download-btn')) return false;

    const image = getActiveViewerImage(viewer, legacy);
    if (!image) return false;

    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-label', getDownloadLabel());
    button.title = getDownloadLabel();
    button.className = 'twitter-image-viewer-download-btn';
    button.innerHTML = `${getDownloadIconMarkup()}<span>${getButtonText()}</span>`;
    button.style.cssText = `
        position: absolute;
        inset-block-start: 12px;
        inset-inline-start: 60px;
        z-index: 10;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        block-size: 32px;
        gap: 4px;
        padding: 0 10px;
        border: 1px solid rgba(255, 255, 255, 0.28);
        border-radius: 9999px;
        background: rgba(15, 20, 25, 0.72);
        color: #ffffff;
        cursor: pointer;
        font-family: inherit;
        font-size: 13px;
        line-height: 20px;
        white-space: nowrap;
    `;

    button.addEventListener('click', (event) => {
        event.stopPropagation();
        event.preventDefault();
        const currentImage = getActiveViewerImage(viewer, legacy);
        if (!currentImage) return;
        void downloadImages([currentImage], getViewerImageIndex());
    });

    viewer.appendChild(button);
    return true;
}

function addDownloadButtonToAllTweets() {
    const tweets = getTweetElements();
    let addedButtons = false;

    tweets.forEach((tweet) => {
        if (addDownloadButtonToTweet(tweet)) {
            addedButtons = true;
        }
    });

    return addedButtons;
}

function addDownloadButton(retryCount = 0) {
    const addedButtons = addDownloadButtonToAllTweets();

    if (!addedButtons && retryCount < 5) {
        setTimeout(() => addDownloadButton(retryCount + 1), 1000);
    }
}

function scanPage() {
    addDownloadButtonToAllTweets();
    addDownloadButtonToViewer();
}

function scheduleScan() {
    if (scanTimer !== null) return;
    scanTimer = setTimeout(() => {
        scanTimer = null;
        scanPage();
    }, 100);
}

function observeChanges() {
    const observer = new MutationObserver((mutationsList) => {
        for (const mutation of mutationsList) {
            if (mutation.type === 'attributes') {
                if (mutation.target?.matches?.(MEDIA_IMG_SELECTOR)) {
                    scheduleScan();
                    return;
                }
                continue;
            }

            if (mutation.type !== 'childList' || mutation.addedNodes.length === 0) continue;

            for (const node of mutation.addedNodes) {
                if (node.nodeType !== Node.ELEMENT_NODE) continue;

                if (
                    node.classList?.contains('twitter-image-download-action-item') ||
                    node.classList?.contains('twitter-image-download-btn') ||
                    node.classList?.contains('twitter-image-viewer-download-btn')
                ) {
                    continue;
                }

                if (
                    node.matches?.(`article, [role="dialog"], ${LEGACY_VIEWER_SELECTOR}, ${MEDIA_IMG_SELECTOR}, div[role="group"]`) ||
                    node.querySelector?.(`article, [role="dialog"], ${LEGACY_VIEWER_SELECTOR}, ${MEDIA_IMG_SELECTOR}`) ||
                    mutation.target?.closest?.(`article, [role="dialog"], ${LEGACY_VIEWER_SELECTOR}`)
                ) {
                    scheduleScan();
                    return;
                }
            }
        }
    });

    observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['src']
    });
}

function checkVisibleTweets() {
    const tweets = getTweetElements();
    tweets.forEach((tweet) => {
        if (isElementInViewport(tweet)) {
            addDownloadButtonToTweet(tweet);
        }
    });
}

function isElementInViewport(element) {
    const rect = element.getBoundingClientRect();
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth;
    return rect.bottom > 0 &&
        rect.top < viewportHeight &&
        rect.right > 0 &&
        rect.left < viewportWidth;
}

function debounce(func, wait) {
    let timeout;
    return function debounced(...args) {
        clearTimeout(timeout);
        timeout = setTimeout(() => func(...args), wait);
    };
}

function parseStatusHref(href) {
    if (!href || typeof href !== 'string') return null;

    let pathname = href;
    try {
        pathname = new URL(href, 'https://x.com').pathname;
    } catch {
        pathname = href;
    }

    const match = pathname.match(/^\/([^/]+)\/status\/(\d+)(?:\/|$)/);
    if (!match) return null;

    return {
        userId: match[1],
        tweetId: match[2]
    };
}

function extractUserIdFromHref(href) {
    if (!href || typeof href !== 'string') return null;

    let pathname = href;
    try {
        pathname = new URL(href, 'https://x.com').pathname;
    } catch {
        pathname = href;
    }

    const segments = pathname.split('/').filter(Boolean);
    if (segments.length !== 1) return null;

    const candidate = segments[0];
    if (NON_USER_PATH_SEGMENTS.has(candidate.toLowerCase())) return null;
    return candidate;
}

function extractTweetInfo(image) {
    let userId = 'unknown';
    let tweetId = 'unknown';

    const imageStatusLink = image.closest?.('a[href*="/status/"]');
    const imageLinkInfo = parseStatusHref(imageStatusLink?.getAttribute?.('href') || imageStatusLink?.href);
    if (imageLinkInfo) {
        if (imageLinkInfo.userId !== 'i') userId = imageLinkInfo.userId;
        tweetId = imageLinkInfo.tweetId;
    }

    let tweetContainer = image.closest?.('article') || null;
    while (tweetContainer && (userId === 'unknown' || tweetId === 'unknown')) {
        const timeElement = tweetContainer.querySelector?.('time');
        const timeLink = timeElement?.closest?.('a');
        if (timeLink) {
            const timeHref = timeLink.getAttribute?.('href') || timeLink.href;
            const timeInfo = parseStatusHref(timeHref);
            if (timeInfo) {
                if (userId === 'unknown' && timeInfo.userId !== 'i') userId = timeInfo.userId;
                if (tweetId === 'unknown') tweetId = timeInfo.tweetId;
            } else if (tweetId === 'unknown' && timeLink.href) {
                tweetId = timeLink.href.split('/').pop() || tweetId;
            }
        }

        if ((userId === 'unknown' || tweetId === 'unknown') && tweetContainer.querySelectorAll) {
            const statusLinks = Array.from(tweetContainer.querySelectorAll('a[href*="/status/"]'))
                .filter((link) => !link.closest || link.closest('article') === tweetContainer);
            for (const link of statusLinks) {
                const info = parseStatusHref(link.getAttribute?.('href') || link.href);
                if (!info) continue;
                if (userId === 'unknown' && info.userId !== 'i') userId = info.userId;
                if (tweetId === 'unknown') tweetId = info.tweetId;
                if (userId !== 'unknown' && tweetId !== 'unknown') break;
            }
        }

        if (userId === 'unknown') {
            const legacyUserLink = tweetContainer.querySelector?.('a[role="link"][href^="/"]');
            if (legacyUserLink?.href) {
                userId = legacyUserLink.href.split('/').pop() || userId;
            } else if (tweetContainer.querySelectorAll) {
                const profileLinks = Array.from(tweetContainer.querySelectorAll('a[href^="/"]'))
                    .filter((link) => !link.closest || link.closest('article') === tweetContainer);
                for (const link of profileLinks) {
                    const candidate = extractUserIdFromHref(link.getAttribute?.('href') || link.href);
                    if (candidate) {
                        userId = candidate;
                        break;
                    }
                }
            }
        }

        tweetContainer = tweetContainer.parentElement?.closest?.('article') || null;
    }

    if (userId === 'unknown' || tweetId === 'unknown') {
        const currentTweet = parseStatusHref(window.location.pathname);
        if (currentTweet) {
            if (userId === 'unknown' && currentTweet.userId !== 'i') userId = currentTweet.userId;
            if (tweetId === 'unknown') tweetId = currentTweet.tweetId;
        }
    }

    return { userId, tweetId };
}

function formatFileName(format, image, url, imageIndex) {
    const now = new Date();
    const { userId, tweetId } = extractTweetInfo(image);

    const media = getMediaMetadata(url);
    const replacements = {
        '<userid>': userId,
        '<tweetid>': tweetId,
        '<imageindex>': imageIndex,
        '<mediaid>': media.id,
        '<hash>': media.id,
        '<filename>': media.filename,
        '<ext>': media.ext,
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

    if (!fileName.toLowerCase().endsWith(`.${media.ext.toLowerCase()}`)) {
        fileName += `.${media.ext}`;
    }

    return fileName;
}

function getMediaMetadata(url) {
    const parsedUrl = new URL(url);
    const pathSegment = decodeURIComponent(parsedUrl.pathname.split('/').filter(Boolean).pop() || 'unknown');
    const extensionMatch = pathSegment.match(/\.([a-z0-9]+)$/i);
    const id = extensionMatch ? pathSegment.slice(0, -(extensionMatch[0].length)) : pathSegment;
    const ext = parsedUrl.searchParams.get('format') || extensionMatch?.[1] || 'jpg';

    return {
        id,
        ext,
        filename: `${id}.${ext}`
    };
}

function getDownloadLabel() {
    const language = navigator.language || navigator.userLanguage;
    return language.startsWith('zh') ? '下载原图' : 'Download original images';
}

function getButtonText() {
    const language = navigator.language || navigator.userLanguage;
    return language.startsWith('zh') ? '下载原图' : 'Download Original';
}


addDownloadButton();
addDownloadButtonToViewer();
observeChanges();
window.addEventListener('scroll', debounce(() => {
    scanPage();
    checkVisibleTweets();
}, 300));
