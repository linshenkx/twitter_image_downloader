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
                addEventListener() {},
                setAttribute(name, value) { this[name] = value; },
                style: {}
            };
        },
        getElementById: (id) => headChildren.find((element) => element.id === id),
        querySelectorAll: () => []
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
        window: { addEventListener() {} }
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

test('keeps the text download control aligned with the native share action', () => {
    const chrome = {
        runtime: { sendMessage() {} },
        storage: { sync: { get(defaults, callback) { callback(defaults); } } }
    };
    const content = loadContentScript(chrome);
    const actionBarChildren = [];
    const shareActionChildren = [];
    let shareActionItem;
    const shareButton = {
        classList: { contains: () => false },
        parentElement: null
    };
    const actionBar = {
        appendChild(element) { actionBarChildren.push(element); },
        querySelector() { return null; },
        querySelectorAll(selector) { return selector === 'button' ? [shareButton] : []; }
    };
    shareActionItem = {
        parentElement: actionBar,
        style: {},
        appendChild(element) { shareActionChildren.push(element); }
    };
    shareButton.parentElement = shareActionItem;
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
    assert.equal(actionBarChildren.length, 0);
    assert.equal(shareActionChildren.length, 1);
    assert.equal(shareActionChildren[0].tagName, 'BUTTON');
    assert.equal(shareActionChildren[0].textContent, 'Download Original');
    assert.equal(shareActionChildren[0]['aria-label'], 'Download original images');
    assert.equal(shareActionItem.style.display, 'flex');
    assert.equal(shareActionItem.style.gap, '12px');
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
