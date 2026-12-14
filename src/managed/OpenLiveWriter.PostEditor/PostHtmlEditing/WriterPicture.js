    // Runs inside WriterEditor's script. Selection tokens stay in the editor, outside the post HTML.
    let ribbonPicture = null;
    let pictureToken = 0;
    let lastPictureMessage;
    let replacingPicture = false;
    const pictureSizing = new WeakMap();
    const pictureMargins = ['Left', 'Top', 'Right', 'Bottom'];

    function setRibbonPicture(img) {
        if (ribbonPicture !== img) {
            ribbonPicture = img;
            ++pictureToken;
        }
        publishRibbonPicture();
    }

    function pictureAnchor(img) {
        const anchor = img.closest('a');
        return anchor && root.contains(anchor) ? anchor : null;
    }

    function ownsPicture(anchor, img) {
        if (!anchor) return true;
        // Keep links that also contain text or a second picture intact.
        for (let node = img.parentElement; node; node = node.parentElement) {
            if (node.children.length !== 1 || node.textContent.trim()) return false;
            if (node === anchor) return true;
        }
        return false;
    }

    function pictureAlignment(img, style) {
        if (style.float === 'left' || style.float === 'right') return style.float;
        if (style.display === 'block' && img.style.marginLeft === 'auto' && img.style.marginRight === 'auto')
            return 'center';
        const alignment = img.getAttribute('align')?.toLowerCase();
        return ['left', 'center', 'right'].includes(alignment) ? alignment : 'none';
    }

    // img.width is constrained by the viewport. Never write that preview size back to the post.
    function authoredPictureSize(img) {
        function pixels(key) {
            const inline = img.style[key];
            if (/^\d+(\.\d+)?px$/.test(inline)) return Math.round(parseFloat(inline));
            const attr = img.getAttribute(key)?.trim() || '';
            return /^\d+$/.test(attr) ? Number(attr) : 0;
        }
        let width = pixels('width'), height = pixels('height');
        const ratio = img.naturalWidth / img.naturalHeight;
        if (Number.isFinite(ratio) && ratio > 0) {
            if (width && !height) height = Math.round(width / ratio);
            if (height && !width) width = Math.round(height * ratio);
        }
        return { width: width || img.naturalWidth || img.width, height: height || img.naturalHeight || img.height };
    }

    function publishRibbonPicture() {
        const img = ribbonPicture;
        const state = { generation, id: 0 };
        if (img && root.contains(img)) {
            const anchor = pictureAnchor(img);
            const style = getComputedStyle(img);
            const alignment = pictureAlignment(img, style);
            Object.assign(state, {
                id: pictureToken, ...authoredPictureSize(img),
                naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight,
                locked: pictureSizing.get(img)?.locked ?? true, alignment,
                source: urls.get(img.src) || img.getAttribute('src') || '', alt: img.alt, title: img.title,
                canEditLink: ownsPicture(anchor, img), href: anchor?.getAttribute('href') || '',
                linkTitle: anchor?.title || '', target: anchor?.target || '', rel: anchor?.rel || ''
            });
            for (const side of pictureMargins)
                state['margin' + side] = readPictureMargin(style, alignment, side);
        }
        const message = 'pictureState:' + JSON.stringify(state);
        if (message !== lastPictureMessage) {
            lastPictureMessage = message;
            view.postMessage(message);
        }
    }

    function readPictureMargin(style, alignment, side) {
        if (alignment === 'center' && (side === 'Left' || side === 'Right')) return 0;
        return Math.max(0, Math.min(999, Math.round(parseFloat(style['margin' + side]) || 0)));
    }

    function pictureDimension(value) {
        return Math.max(1, Math.min(32767, Math.round(value)));
    }

    function resizePicture(img, width, height) {
        if (width > 0) {
            img.style.removeProperty('width');
            img.width = pictureDimension(width);
        }
        if (height > 0) {
            img.style.removeProperty('height');
            img.height = pictureDimension(height);
        }
    }

    function alignPicture(img, alignment) {
        const centered = img.style.marginLeft === 'auto' && img.style.marginRight === 'auto';
        img.removeAttribute('align');
        img.style.float = alignment === 'left' || alignment === 'right' ? alignment : 'none';
        if (alignment === 'center') {
            img.style.display = 'block';
            img.style.marginLeft = 'auto';
            img.style.marginRight = 'auto';
        } else if (centered) {
            img.style.removeProperty('display');
            img.style.removeProperty('margin-left');
            img.style.removeProperty('margin-right');
        }
    }

    function setPictureAttribute(element, name, value) {
        if (value) element.setAttribute(name, value);
        else element.removeAttribute(name);
    }

    registerCommand('picture', ({ id, operation, argument }) => {
        const before = ribbonPicture;
        if (id !== pictureToken || !before || !root.contains(before)) return;

        const sizing = { ...(pictureSizing.get(before) || { locked: true, ratio: 0 }) };
        const size = authoredPictureSize(before);
        const ratio = size.width / size.height || before.naturalWidth / before.naturalHeight;
        const validRatio = Number.isFinite(ratio) && ratio > 0 ? ratio : 0;
        if (operation === 'lock') {
            pictureSizing.set(before, { locked: !sizing.locked, ratio: validRatio });
            publishRibbonPicture();
            return;
        }
        if (operation === 'classic') {
            // Hand the selected picture to a classic picture tool. The host validates the tool name.
            if (typeof argument !== 'string' || !/^[a-z]+$/.test(argument)) return;
            const source = el => urls.get(el.src) || el.getAttribute('src') || '';
            const src = source(before);
            if (!src) return;
            // A post may use the same picture more than once.
            const occurrence = Array.from(root.querySelectorAll('img')).filter(el => source(el) === src).indexOf(before);
            view.postMessage('pictureTool:' + generation + ':' + argument + ':' + occurrence + ':' + src);
            return;
        }

        const anchor = pictureAnchor(before);
        const wholeAnchor = anchor && ownsPicture(anchor, before);
        const original = anchor || before;
        const img = before.cloneNode(false);
        let link = anchor?.cloneNode(true);
        if (link) {
            // Inserting HTML into part of an anchor can move the new image outside it.
            const imageIndex = Array.from(anchor.querySelectorAll('img')).indexOf(before);
            link.querySelectorAll('img')[imageIndex].replaceWith(img);
        }
        let editedHtml;

        switch (operation) {
            case 'width':
            case 'height': {
                const aspect = sizing.locked && (sizing.ratio || validRatio);
                resizePicture(img, operation === 'width' ? argument : aspect && argument * aspect,
                    operation === 'height' ? argument : aspect && argument / aspect);
                if (aspect) sizing.ratio = aspect;
                break;
            }
            case 'size':
                resizePicture(img, argument.width, argument.height);
                sizing.ratio = argument.width / argument.height;
                break;
            case 'alignment':
                alignPicture(img, argument);
                break;
            case 'margins': {
                const style = getComputedStyle(before);
                const alignment = pictureAlignment(before, style);
                if (alignment === 'center' && (argument.left > 0 || argument.right > 0))
                    alignPicture(img, 'none');
                for (const side of pictureMargins) {
                    const value = argument[side.toLowerCase()];
                    if (value !== readPictureMargin(style, alignment, side)) img.style['margin' + side] = value + 'px';
                }
                break;
            }
            case 'alt':
                img.alt = argument.alt;
                setPictureAttribute(img, 'title', argument.title);
                break;
            case 'link':
                if (anchor && !wholeAnchor) return;
                if (!argument) {
                    editedHtml = link?.innerHTML || img.outerHTML;
                    break;
                }
                if (/^(?:javascript|vbscript|data):/i.test(argument.href.replace(/[\u0000-\u0020]/g, ''))) return;
                if (!link) {
                    link = document.createElement('a');
                    link.append(img);
                }
                link.setAttribute('href', argument.href);
                setPictureAttribute(link, 'title', argument.title);
                setPictureAttribute(link, 'target', argument.target);
                setPictureAttribute(link, 'rel', argument.rel);
                break;
            default:
                return;
        }

        editedHtml ??= (link || img).outerHTML;
        if (editedHtml === original.outerHTML) return;
        const index = Array.from(root.querySelectorAll('img')).indexOf(before);
        // Keep Chromium from inserting into the adjacent inline element at the start of the range.
        const boundary = document.createElement('span');
        boundary.contentEditable = 'false';
        boundary.textContent = '\u200b';
        let replaced;
        replacingPicture = true;
        try {
            original.before(boundary);
            const range = document.createRange();
            range.selectNode(original);
            const selection = getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            replaced = document.execCommand('insertHTML', false, editedHtml);
        } finally {
            boundary.remove();
            replacingPicture = false;
        }
        if (replaced) {
            const after = root.querySelectorAll('img')[index];
            if (after) {
                ribbonPicture = after;
                pictureSizing.set(after, sizing);
                selectImage(after);
            } else hide();
        }
    });

    root.addEventListener('load', event => {
        if (event.target === ribbonPicture) publishRibbonPicture();
    }, true);
    root.addEventListener('input', () => {
        if (!replacingPicture && ribbonPicture && !root.contains(ribbonPicture)) hide();
    });
    document.addEventListener('selectionchange', () => {
        if (!ribbonPicture || !document.hasFocus() || document.activeElement !== root) return;
        const selection = getSelection();
        if (selection.isCollapsed || !selection.getRangeAt(0).intersectsNode(ribbonPicture)) hide();
    });
