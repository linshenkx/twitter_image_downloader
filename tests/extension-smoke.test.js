const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const repoRoot = path.resolve(__dirname, '..');

function loadContentScript(chrome) {
    const headChildren = [];
    const document = {
        body: {},
        head: { appendChild: (element) => headChildren.push(element) },
        createElement(tagName) {
            return {
                tagName: tagName.toUpperCase(),
                addEventListener(eventName, callback) {
                    this.listeners ??= {};
                    this.listeners[eventName] = callback;
                },
                children: [],
                appendChild(element) { this.children.push(element); },
                setAttribute(name, value) { this[name] = value; },
                style: {}
            };
        },
        getElementById: (id) => headChildren.find((element) => element.id === id),
        querySelectorAll: () => [],
        querySelector: () => null
    };
    const context = vm.createContext({
        URL,
        chrome,
        console,
        document,
        MutationObserver: class { observe() {} },
        Node: { ELEMENT_NODE: 1 },
        navigator: { language: 'en-US' },
        setTimeout,
        clearTimeout,
        window: { addEventListener() {}, location: { pathname: '/NASA/status/123' } }
    });

    vm.runInContext(fs.readFileSync(path.join(repoRoot, 'src', 'content.js'), 'utf8'), context);
    return context;
}

function createImage(mediaId, format) {
    const article = {
        querySelector(selector) {
            if (selector.startsWith('a[role')) return { href: 'https://x.com/NASA' };
            if (selector === 'time') return { closest: () => ({ href: 'https://x.com/NASA/status/123' }) };
            return null;
        }
    };

    return {
        src: `https://pbs.twimg.com/media/${mediaId}?format=${format}&name=medium`,
        closest: () => article
    };
}

test('downloads media in DOM order with normalized, folder-aware filenames', async () => {
    const requests = [];
    let activeDownloads = 0;
    let maxActiveDownloads = 0;
    const chrome = {
        runtime: {
            sendMessage(request, callback) {
                requests.push(request);
                activeDownloads += 1;
                maxActiveDownloads = Math.max(maxActiveDownloads, activeDownloads);
                setTimeout(() => {
                    activeDownloads -= 1;
                    callback({ ok: true, downloadId: requests.length });
                }, 1);
            }
        },
        storage: {
            sync: {
                get(defaults, callback) {
                    callback({ ...defaults, fileNameFormat: 'Twitter/<userid>/<tweetid>-<imageindex>.<ext>' });
                }
            }
        }
    };
    const content = loadContentScript(chrome);

    await content.downloadImages([
        createImage('first', 'jpg'),
        createImage('second', 'png'),
        createImage('third', 'webp')
    ]);

    assert.equal(maxActiveDownloads, 1);
    assert.deepEqual(requests.map((request) => request.url), [
        'https://pbs.twimg.com/media/first?format=jpg&name=orig',
        'https://pbs.twimg.com/media/second?format=png&name=orig',
        'https://pbs.twimg.com/media/third?format=webp&name=orig'
    ]);
    assert.deepEqual(requests.map((request) => request.fileName), [
        'Twitter/NASA/123-0.jpg',
        'Twitter/NASA/123-1.png',
        'Twitter/NASA/123-2.webp'
    ]);
});

test('adds an icon-and-text download control after X native actions', () => {
    const chrome = {
        runtime: { sendMessage() {} },
        storage: { sync: { get(defaults, callback) { callback(defaults); } } }
    };
    const content = loadContentScript(chrome);
    const actionBarChildren = [];
    const actionBar = {
        appendChild(element) { actionBarChildren.push(element); },
        querySelector() { return null; }
    };
    const image = createImage('first', 'jpg');
    const tweet = {
        querySelector(selector) {
            if (selector === 'div[role="group"]') return actionBar;
            return null;
        },
        querySelectorAll() { return [image]; },
        setAttribute() {}
    };

    assert.equal(content.addDownloadButtonToTweet(tweet), true);
    assert.equal(actionBarChildren.length, 1);
    assert.equal(actionBarChildren[0].tagName, 'DIV');
    assert.match(actionBarChildren[0].style.cssText, /block-size: 26px/);
    assert.match(actionBarChildren[0].style.cssText, /align-self: center/);
    assert.match(actionBarChildren[0].style.cssText, /order: 99/);
    assert.match(actionBarChildren[0].style.cssText, /margin-inline-start: 16px/);
    assert.equal(actionBarChildren[0].children[0]['aria-label'], 'Download original images');
    assert.match(actionBarChildren[0].children[0].innerHTML, /<svg/);
    assert.match(actionBarChildren[0].children[0].innerHTML, /stroke="currentColor"/);
    assert.match(actionBarChildren[0].children[0].innerHTML, /Download Original/);
    assert.match(actionBarChildren[0].children[0].style.cssText, /border-radius: 9999px/);
});

test('exposes stable media URL naming variables', () => {
    const chrome = {
        runtime: { sendMessage() {} },
        storage: { sync: { get(defaults, callback) { callback(defaults); } } }
    };
    const content = loadContentScript(chrome);

    assert.equal(
        content.formatFileName(
            'Twitter/<mediaid>-<hash>-<filename>',
            createImage('GpYxEgybkAAtWBy', 'jpeg'),
            'https://pbs.twimg.com/media/GpYxEgybkAAtWBy?format=jpeg&name=orig',
            0
        ),
        'Twitter/GpYxEgybkAAtWBy-GpYxEgybkAAtWBy-GpYxEgybkAAtWBy.jpeg'
    );
});

test('adds a viewer download control and retains the current photo index', async () => {
    const requests = [];
    const chrome = {
        runtime: {
            sendMessage(request, callback) {
                requests.push(request);
                callback({ ok: true, downloadId: 1 });
            }
        },
        storage: {
            sync: {
                get(defaults, callback) {
                    callback({ ...defaults, fileNameFormat: 'Twitter/<tweetid>-<imageindex>.<ext>' });
                }
            }
        }
    };
    const content = loadContentScript(chrome);
    const viewerChildren = [];
    const image = createImage('third', 'jpg');
    const viewer = {
        appendChild(element) { viewerChildren.push(element); },
        querySelector(selector) {
            if (selector === 'img[src*="pbs.twimg.com/media"]') return image;
            return null;
        }
    };
    content.window.location.pathname = '/NASA/status/123/photo/3';
    content.document.querySelector = (selector) => selector === '[data-testid="swipe-to-dismiss"]' ? viewer : null;

    assert.equal(content.addDownloadButtonToViewer(), true);
    assert.equal(viewerChildren.length, 1);
    assert.match(viewerChildren[0].style.cssText, /inset-inline-start: 60px/);
    assert.match(viewerChildren[0].innerHTML, /Download Original/);

    viewerChildren[0].listeners.click({ stopPropagation() {}, preventDefault() {} });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(requests[0].fileName, 'Twitter/123-2.jpg');
});

test('supports X new DOM without data-testid, skips nested quoted articles, and picks the engagement group', async () => {
    const requests = [];
    const chrome = {
        runtime: {
            sendMessage(request, callback) {
                requests.push(request);
                callback({ ok: true, downloadId: requests.length });
            }
        },
        storage: {
            sync: {
                get(defaults, callback) {
                    callback({ ...defaults, fileNameFormat: 'Twitter/<userid>/<tweetid>-<imageindex>.<ext>' });
                }
            }
        }
    };
    const content = loadContentScript(chrome);

    const videoGroup = {
        getAttribute(name) { return name === 'role' ? 'group' : null; },
        closest(selector) { return selector === 'article' ? tweet : null; },
        querySelector() { return null; },
        appendChild() { throw new Error('Should not append to video group'); }
    };
    const actionBarChildren = [];
    const replySlot = { id: 'reply' };
    const shareSlot = { id: 'share' };
    const engagementGroup = {
        children: [replySlot, shareSlot],
        get lastElementChild() { return this.children[this.children.length - 1]; },
        getAttribute(name) { return name === 'role' ? 'group' : null; },
        closest(selector) { return selector === 'article' ? tweet : null; },
        querySelector(selector) {
            if (selector.includes('data-engagement-action')) return {};
            return null;
        },
        insertBefore(element, referenceNode) {
            const index = this.children.indexOf(referenceNode);
            this.children.splice(index, 0, element);
            actionBarChildren.push(element);
        },
        appendChild(element) {
            this.children.push(element);
            actionBarChildren.push(element);
        }
    };
    const photoLink = {
        getAttribute(name) { return name === 'href' ? '/9hills/status/2135029690108981368/photo/1' : null; },
        href: 'https://x.com/9hills/status/2135029690108981368/photo/1'
    };
    const image = {
        src: 'https://pbs.twimg.com/media/HaEl83cbcAA98pU?format=jpg&name=large',
        closest(selector) {
            if (selector === 'a[href*="/status/"]') return photoLink;
            if (selector === 'article') return tweet;
            return null;
        }
    };
    const tweet = {
        parentElement: { closest: () => null },
        closest: () => null,
        querySelectorAll(selector) {
            if (selector === 'img[src*="pbs.twimg.com/media"]') return [image];
            if (selector === 'div[role="group"]') return [videoGroup, engagementGroup];
            return [];
        },
        querySelector() { return null; },
        setAttribute() {}
    };
    const quotedTweet = {
        parentElement: { closest: (selector) => selector === 'article' ? tweet : null },
        closest: (selector) => selector === '[data-slot="embedded-tweet-frame"]' ? {} : null,
        querySelectorAll() { return [image]; },
        querySelector() { return null; },
        setAttribute() { throw new Error('Should not process nested quoted article'); }
    };

    content.document.querySelectorAll = (selector) => selector === 'article' ? [tweet, quotedTweet] : [];

    assert.equal(content.addDownloadButtonToAllTweets(), true);
    assert.equal(actionBarChildren.length, 1);
    assert.equal(engagementGroup.lastElementChild, shareSlot);
    assert.equal(engagementGroup.children[1], actionBarChildren[0]);

    actionBarChildren[0].children[0].listeners.click({ stopPropagation() {}, preventDefault() {} });
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, 'https://pbs.twimg.com/media/HaEl83cbcAA98pU?format=jpg&name=orig');
    assert.equal(requests[0].fileName, 'Twitter/9hills/2135029690108981368-0.jpg');
});

test('extracts userid and tweetid from X new DOM status links without time or role=link', () => {
    const chrome = {
        runtime: { sendMessage() {} },
        storage: { sync: { get(defaults, callback) { callback(defaults); } } }
    };
    const content = loadContentScript(chrome);

    const statusLink = {
        getAttribute(name) { return name === 'href' ? '/ixiaowenz/status/2135183141002498311' : null; },
        closest(selector) { return selector === 'article' ? article : null; }
    };
    const article = {
        parentElement: null,
        querySelector() { return null; },
        querySelectorAll(selector) {
            if (selector === 'a[href*="/status/"]') return [statusLink];
            return [];
        }
    };
    const image = {
        src: 'https://pbs.twimg.com/media/HaGxv3YaoAALzQj?format=jpg&name=large',
        closest(selector) {
            if (selector === 'article') return article;
            return null;
        }
    };

    assert.equal(
        content.formatFileName(
            'Twitter/<userid>_<tweetid>_<imageindex>.<ext>',
            image,
            'https://pbs.twimg.com/media/HaGxv3YaoAALzQj?format=jpg&name=orig',
            0
        ),
        'Twitter/ixiaowenz_2135183141002498311_0.jpg'
    );
});

test('supports X new dialog viewer, ignores sidebar reply images, and tracks active carousel slide on click', async () => {
    const requests = [];
    const chrome = {
        runtime: {
            sendMessage(request, callback) {
                requests.push(request);
                callback({ ok: true, downloadId: requests.length });
            }
        },
        storage: {
            sync: {
                get(defaults, callback) {
                    callback({ ...defaults, fileNameFormat: 'Twitter/<userid>/<tweetid>-<imageindex>-<mediaid>.<ext>' });
                }
            }
        }
    };
    const content = loadContentScript(chrome);

    const slide1Image = {
        src: 'https://pbs.twimg.com/media/SlideOne?format=jpg&name=large',
        closest: () => null
    };
    const slide2Image = {
        src: 'https://pbs.twimg.com/media/SlideTwo?format=png&name=large',
        closest: () => null
    };
    const sidebarReplyImage = {
        src: 'https://pbs.twimg.com/media/SidebarReply?format=jpg&name=large',
        closest: (selector) => selector === 'article' ? {} : null
    };

    let activeSlideIndex = 0;
    const slide1 = {
        get inert() { return activeSlideIndex !== 0; },
        getAttribute(name) { return name === 'aria-hidden' && activeSlideIndex !== 0 ? 'true' : null; },
        closest: () => null,
        querySelector(selector) { return selector.includes('pbs.twimg.com/media') ? slide1Image : null; }
    };
    const slide2 = {
        get inert() { return activeSlideIndex !== 1; },
        getAttribute(name) { return name === 'aria-hidden' && activeSlideIndex !== 1 ? 'true' : null; },
        closest: () => null,
        querySelector(selector) { return selector.includes('pbs.twimg.com/media') ? slide2Image : null; }
    };

    const dialogChildren = [];
    const mediaDialog = {
        appendChild(element) { dialogChildren.push(element); },
        querySelector(selector) {
            if (selector === '.twitter-image-viewer-download-btn') return dialogChildren[0] || null;
            return null;
        },
        querySelectorAll(selector) {
            if (selector === '[role="listitem"]') return [slide1, slide2];
            if (selector === 'img[src*="pbs.twimg.com/media"]') return [slide1Image, slide2Image, sidebarReplyImage];
            return [];
        }
    };

    const videoOnlyDialogChildren = [];
    const videoOnlyDialog = {
        appendChild(element) { videoOnlyDialogChildren.push(element); },
        querySelector() { return null; },
        querySelectorAll(selector) {
            if (selector === 'img[src*="pbs.twimg.com/media"]') return [sidebarReplyImage];
            return [];
        }
    };

    content.document.querySelector = () => null;
    content.document.querySelectorAll = (selector) => selector === '[role="dialog"]' ? [videoOnlyDialog] : [];
    assert.equal(content.addDownloadButtonToViewer(), false);
    assert.equal(videoOnlyDialogChildren.length, 0);

    content.window.location.pathname = '/9hills/status/2135029690108981368/photo/1';
    content.document.querySelectorAll = (selector) => selector === '[role="dialog"]' ? [mediaDialog] : [];

    assert.equal(content.addDownloadButtonToViewer(), true);
    assert.equal(dialogChildren.length, 1);

    // Click on slide 1
    dialogChildren[0].listeners.click({ stopPropagation() {}, preventDefault() {} });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(requests[0].url, 'https://pbs.twimg.com/media/SlideOne?format=jpg&name=orig');
    assert.equal(requests[0].fileName, 'Twitter/9hills/2135029690108981368-0-SlideOne.jpg');

    // Switch carousel to slide 2 without remounting the dialog
    activeSlideIndex = 1;
    content.window.location.pathname = '/9hills/status/2135029690108981368/photo/2';

    dialogChildren[0].listeners.click({ stopPropagation() {}, preventDefault() {} });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(requests[1].url, 'https://pbs.twimg.com/media/SlideTwo?format=png&name=orig');
    assert.equal(requests[1].fileName, 'Twitter/9hills/2135029690108981368-1-SlideTwo.png');
});

test('background starts a download with a relative forward-slash path', () => {
    let listener;
    let downloadOptions;
    const chrome = {
        runtime: {
            onMessage: { addListener(callback) { listener = callback; } },
            lastError: null
        },
        downloads: {
            download(options, callback) {
                downloadOptions = options;
                callback(42);
            }
        }
    };
    const context = vm.createContext({ chrome, console });

    vm.runInContext(fs.readFileSync(path.join(repoRoot, 'src', 'background.js'), 'utf8'), context);
    let response;
    assert.equal(listener({ url: 'https://pbs.twimg.com/media/photo?format=jpg', fileName: 'Twitter\\NASA\\1.jpg' }, null, (value) => {
        response = value;
    }), true);

    assert.deepEqual(JSON.parse(JSON.stringify(downloadOptions)), {
        url: 'https://pbs.twimg.com/media/photo?format=jpg',
        filename: 'Twitter/NASA/1.jpg',
        saveAs: false,
        conflictAction: 'uniquify'
    });
    assert.deepEqual(JSON.parse(JSON.stringify(response)), { ok: true, downloadId: 42, filename: 'Twitter/NASA/1.jpg' });
});

test('background rejects paths outside Chrome downloads', () => {
    let listener;
    const chrome = {
        runtime: { onMessage: { addListener(callback) { listener = callback; } } },
        downloads: { download() { throw new Error('Should not be called'); } }
    };
    const context = vm.createContext({ chrome, console });

    vm.runInContext(fs.readFileSync(path.join(repoRoot, 'src', 'background.js'), 'utf8'), context);
    let response;
    listener({ url: 'https://pbs.twimg.com/media/photo?format=jpg', fileName: 'C:\\outside.jpg' }, null, (value) => {
        response = value;
    });

    assert.deepEqual(JSON.parse(JSON.stringify(response)), {
        ok: false,
        error: "The download filename must be a relative path inside Chrome's Downloads folder."
    });
});
