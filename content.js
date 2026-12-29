(function() {
    'use strict';

    console.log("Auto MCQ Solver extension loaded and running in frame:", window.location.href);

    function simulateClick(element) {
        if (!element) return;

        // Dispatch mousedown and mouseup for elements that listen to them (some Web Components)
        const mousedown = new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window, composed: true });
        const mouseup = new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window, composed: true });
        element.dispatchEvent(mousedown);
        element.dispatchEvent(mouseup);

        // Use native click to trigger actual click handlers / form submissions
        try { element.click(); } catch (e) {}
    }

    function querySelectorAllShadows(selector, root = document) {
        const results = [];
        try {
            const elements = root.querySelectorAll(selector);
            results.push(...Array.from(elements));
        } catch (e) {}
        let allNodes = [];
        try {
            allNodes = root.querySelectorAll('*');
        } catch (e) {}
        for (const node of allNodes) {
            if (node.shadowRoot) {
                results.push(...querySelectorAllShadows(selector, node.shadowRoot));
            }
        }
        return results;
    }

    function isVisible(el) {
        if (!el) return false;
        const hasBox = el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0;
        if (!hasBox) return false;
        try {
            return window.getComputedStyle(el).visibility !== 'hidden';
        } catch (e) {
            return true;
        }
    }

    function isDisabled(el) {
        if (!el) return true;
        return Boolean(
            el.disabled ||
            el.hasAttribute('disabled') ||
            el.getAttribute('aria-disabled') === 'true' ||
            el.classList.contains('disabled') ||
            el.classList.contains('is-disabled')
        );
    }

    function hasNonNeutralColor(str) {
        if (!str || typeof str !== 'string') return false;
        const regex = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/gi;
        let match;
        while ((match = regex.exec(str)) !== null) {
            const r = Number(match[1]);
            const g = Number(match[2]);
            const b = Number(match[3]);
            const a = match[4] !== undefined ? Number(match[4]) : 1;
            if (a === 0) continue;
            if (Math.max(r, g, b) - Math.min(r, g, b) > 25) {
                return true;
            }
        }
        return false;
    }

    function discoverOptions() {
        let options = querySelectorAllShadows('.js-mcq-item');
        if (options.length === 0) {
            options = querySelectorAllShadows('.mcq__item, .mcq-item, [class*="mcq__item"], [class*="mcq-item"]');
        }
        if (options.length === 0) {
            const inputs = querySelectorAllShadows('input[type="checkbox"], input[type="radio"]')
                .filter(el => el.id !== 'confirm-exam' && isVisible(el));
            const seen = new Set();
            options = [];
            for (const el of inputs) {
                const container = el.closest('label, li, [role="option"], [role="listitem"], [class*="item"], [class*="option"]') || el.parentElement;
                if (container && !seen.has(container)) {
                    seen.add(container);
                    options.push(container);
                }
            }
        }
        return options.filter(isVisible);
    }

    function isOptionMarked(option) {
        const descendants = querySelectorAllShadows('*', option);
        const allNodes = [option, ...descendants];

        // 1. Text / Badge match
        for (const node of descendants) {
            if (node.nodeType !== Node.ELEMENT_NODE) continue;
            const text = (node.textContent || '').trim();
            if (
                /^[✓✔]?\s*answer$/i.test(text) ||
                /vubuddy/i.test(text) ||
                /correct\s*answer/i.test(text)
            ) {
                return true;
            }
        }

        const html = (option.outerHTML || '').toLowerCase();
        if (html.includes('vubuddy') || html.includes('correct-answer') || html.includes('answer-key')) {
            return true;
        }

        // 2. Attribute / Class match (ignore our own data-auto-* attributes)
        const nodesToCheckAttr = [option, ...Array.from(option.children || [])];
        const attrKeywords = ['vubuddy', 'answer-key', 'correct-answer', 'highlighted'];
        for (const node of nodesToCheckAttr) {
            if (!node || !node.attributes) continue;
            for (const attr of Array.from(node.attributes)) {
                const name = attr.name.toLowerCase();
                if (name.startsWith('data-auto-')) continue;
                const val = (attr.value || '').toLowerCase();
                if (attrKeywords.some(kw => name.includes(kw) || val.includes(kw))) {
                    return true;
                }
            }
        }

        // 3. Pseudo-element (::before / ::after) match
        for (const node of allNodes) {
            if (node.nodeType !== Node.ELEMENT_NODE) continue;
            try {
                const after = window.getComputedStyle(node, '::after').getPropertyValue('content') || '';
                const before = window.getComputedStyle(node, '::before').getPropertyValue('content') || '';
                const combinedText = (after + ' ' + before).toLowerCase();
                if (
                    combinedText.includes('answer') ||
                    combinedText.includes('vubuddy') ||
                    combinedText.includes('correct') ||
                    combinedText.includes('✓') ||
                    combinedText.includes('✔')
                ) {
                    return true;
                }
            } catch (e) {}
        }

        return false;
    }

    function isOptionColored(option) {
        const inlineStyle = (option.getAttribute('style') || '').toLowerCase();
        if (
            inlineStyle.includes('background') ||
            inlineStyle.includes('border') ||
            inlineStyle.includes('color') ||
            inlineStyle.includes('box-shadow')
        ) {
            return true;
        }

        const label = option.querySelector('label') || option.shadowRoot?.querySelector('label');
        const firstCard = option.firstElementChild;
        const targets = [option, label, firstCard].filter(Boolean);
        const seen = new Set();

        for (const el of targets) {
            if (seen.has(el)) continue;
            seen.add(el);
            try {
                const style = window.getComputedStyle(el);
                if (
                    hasNonNeutralColor(style.borderTopColor) ||
                    hasNonNeutralColor(style.borderColor) ||
                    hasNonNeutralColor(style.backgroundColor) ||
                    hasNonNeutralColor(style.boxShadow)
                ) {
                    return true;
                }
            } catch (e) {}
        }

        return false;
    }

    let lastActionTime = 0; // track when we last interacted with an answer or confirm

    function findAndClickHighlightedAnswers() {
        const allOptions = discoverOptions();
        if (allOptions.length === 0) return;

        // Group options by their parent element (so we process one question at a time)
        const groups = new Map();
        allOptions.forEach(opt => {
            const parent = opt.parentElement;
            if (!parent) return;
            if (!groups.has(parent)) groups.set(parent, []);
            groups.get(parent).push(opt);
        });

        for (const [, options] of groups.entries()) {
            if (options.length < 2) continue;

            // Collect ALL matching options (do NOT break after first match for multi-select)
            let targetOptions = [];
            for (const option of options) {
                if (isOptionMarked(option)) {
                    targetOptions.push(option);
                }
            }

            // 4. Computed color/border/background highlight heuristic (only if checks 1–3 found 0)
            if (targetOptions.length === 0) {
                const coloredOptions = options.filter(isOptionColored);
                if (coloredOptions.length >= 1 && coloredOptions.length < options.length) {
                    targetOptions = coloredOptions;
                    console.log("Found highlighted option(s) using computed color heuristic:", coloredOptions.length);
                }
            }

            const now = Date.now();
            for (const targetOption of targetOptions) {
                const input = targetOption.querySelector('input') || targetOption.shadowRoot?.querySelector('input');
                const label = targetOption.querySelector('label') || targetOption.shadowRoot?.querySelector('label');

                // Check if already selected to prevent infinite loops on re-renders
                const isSelected =
                    (input && input.checked) ||
                    targetOption.classList.contains('selected') ||
                    targetOption.classList.contains('is-selected') ||
                    targetOption.classList.contains('checked') ||
                    targetOption.getAttribute('aria-checked') === 'true' ||
                    targetOption.getAttribute('aria-selected') === 'true';

                if (!isSelected) {
                    const lastClickTs = Number(targetOption.dataset.autoClickTs || 0);
                    if (now - lastClickTs > 800) {
                        console.log("TARGET ACQUIRED! Clicking...");
                        if (input) {
                            simulateClick(input);
                        } else if (label) {
                            simulateClick(label);
                        } else {
                            simulateClick(targetOption);
                        }
                        targetOption.dataset.autoClickTs = String(Date.now());
                        targetOption.style.outline = '2px solid #22c55e';
                        lastActionTime = Date.now();
                    }
                } else {
                    targetOption.style.outline = '2px solid #22c55e';
                }
            }
        }
    }

    function clickSubmitAndNext() {
        // Brief 250ms delay to let the frontend framework process state changes
        if (Date.now() - lastActionTime < 250) {
            return;
        }

        const candidateButtons = querySelectorAllShadows('button, [role="button"]');
        const submitRegex = /^(submit|submit\s+answer|submit\s+quiz|submit\s+assessment|finish|finish\s+attempt)$/i;
        const nextTextRegex = /^(next|next\s+question|continue)$/i;
        const nextAriaRegex = /^next(\s+question)?$/i;

        let hasVisibleSubmit = false;
        const submitButtons = [];
        const nextButtons = [];
        const ariaNextButtons = [];

        for (const btn of candidateButtons) {
            if (!isVisible(btn)) continue;

            const text = (btn.textContent || '').trim();
            const lowerText = text.toLowerCase();
            if (lowerText.includes('skip')) continue;

            const isSubmitSelector = btn.matches?.('.submit-button, .adaptive-assessment-submit, .btn__cluster-container button');
            const isSubmitMatch = isSubmitSelector || submitRegex.test(text);

            if (isSubmitMatch) {
                hasVisibleSubmit = true;
                submitButtons.push(btn);
                continue;
            }

            if (btn.matches?.('button.next-button') || nextTextRegex.test(text)) {
                nextButtons.push(btn);
                continue;
            }

            const ariaLabel = (btn.getAttribute('aria-label') || '').trim();
            if (ariaLabel && nextAriaRegex.test(ariaLabel)) {
                ariaNextButtons.push(btn);
            }
        }

        // Click enabled Submit buttons
        for (const submitBtn of submitButtons) {
            if (isDisabled(submitBtn)) continue;
            if (!submitBtn.dataset.autoSubmitted) {
                simulateClick(submitBtn);
                console.log("Auto-clicked submit button");
                submitBtn.dataset.autoSubmitted = 'true';
                lastActionTime = Date.now();
                setTimeout(() => { if (submitBtn) delete submitBtn.dataset.autoSubmitted; }, 1000);
            }
        }

        // Click enabled Next / Continue buttons
        for (const nextBtn of nextButtons) {
            if (isDisabled(nextBtn)) continue;
            if (!nextBtn.dataset.autoNext) {
                simulateClick(nextBtn);
                console.log("Auto-clicked next button");
                nextBtn.dataset.autoNext = 'true';
                lastActionTime = Date.now();
                setTimeout(() => { if (nextBtn) delete nextBtn.dataset.autoNext; }, 1000);
            }
        }

        // Only click icon-only aria-label Next arrows when no visible Submit button is present
        if (!hasVisibleSubmit) {
            for (const nextBtn of ariaNextButtons) {
                if (isDisabled(nextBtn)) continue;
                if (!nextBtn.dataset.autoNext) {
                    simulateClick(nextBtn);
                    console.log("Auto-clicked next arrow button");
                    nextBtn.dataset.autoNext = 'true';
                    lastActionTime = Date.now();
                    setTimeout(() => { if (nextBtn) delete nextBtn.dataset.autoNext; }, 1000);
                }
            }
        }
    }

    function forceCheckReactCheckbox(element) {
        if (!element) return;
        try {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set;
            if (setter) {
                setter.call(element, true);
            } else {
                element.checked = true;
            }
            // Dispatch input and change events only (no extra click, which would toggle it back)
            element.dispatchEvent(new Event('input', { bubbles: true }));
            element.dispatchEvent(new Event('change', { bubbles: true }));
        } catch (e) {}
    }

    function clickConfirm() {
        const confirmCheckboxes = querySelectorAllShadows('#confirm-exam');
        if (confirmCheckboxes.length === 0) return;

        const confirmCheckbox = confirmCheckboxes[0];
        if (!confirmCheckbox || confirmCheckbox.checked) return;

        const now = Date.now();
        const lastConfirmTs = Number(confirmCheckbox.dataset.autoConfirmTs || 0);
        if (now - lastConfirmTs <= 800) return;

        console.log("Auto-clicked confirm submission checkbox");
        simulateClick(confirmCheckbox);

        if (!confirmCheckbox.checked) {
            forceCheckReactCheckbox(confirmCheckbox);
        }

        confirmCheckbox.dataset.autoConfirmTs = String(Date.now());
        lastActionTime = Date.now();
    }

    let lastScrollTime = 0;
    let lastScrollUrl = window.location.href;
    let lastScrollHeight = 0;
    let reachedBottom = false;
    let reachedBottomAt = 0;
    let portionDoneSent = false;
    let lastSidebarClickTs = 0;

    function clickNextPortionInPage() {
        const candidates = querySelectorAllShadows('button, a, [role="button"]');
        const nextTextRegex = /^(next|next\s+(question|page|topic|section|lesson|module|item)|continue)$/i;
        const nextAriaRegex = /^next(\s+(question|page|topic|section|lesson|module|item))?$/i;
        const excludeRegex = /\b(skip|previous|prev|back)\b/i;

        for (const el of candidates) {
            if (!isVisible(el) || isDisabled(el)) continue;

            const text = (el.textContent || '').trim();
            const ariaLabel = (el.getAttribute('aria-label') || '').trim();
            if (excludeRegex.test(text) || excludeRegex.test(ariaLabel)) continue;

            const isNextSelector = el.matches?.('.pagelevelprogress__next, .navigation__next, .next-page, [data-testid*="next" i]');
            const isNextMatch = isNextSelector || nextTextRegex.test(text) || (ariaLabel && nextAriaRegex.test(ariaLabel));

            if (!isNextMatch) continue;
            if (el.dataset.autoNext) continue;

            simulateClick(el);
            console.log("Auto-clicked next portion button in page:", text || ariaLabel);
            el.dataset.autoNext = 'true';
            lastActionTime = Date.now();
            setTimeout(() => { if (el) delete el.dataset.autoNext; }, 1500);
            return true;
        }
        return false;
    }

    function isSidebarItemActive(el) {
        if (!el) return false;
        if (
            el.getAttribute('aria-current') === 'page' ||
            el.getAttribute('aria-current') === 'true' ||
            el.getAttribute('aria-selected') === 'true'
        ) {
            return true;
        }
        const cls = typeof el.className === 'string' ? el.className : '';
        if (/\b(active|is-active|selected|is-selected|current)\b/i.test(cls)) {
            return true;
        }
        try {
            const weight = window.getComputedStyle(el).fontWeight;
            const numWeight = weight === 'bold' ? 700 : parseInt(weight, 10);
            if (Number.isFinite(numWeight) && numWeight >= 600 && el.children.length === 0) {
                return true;
            }
        } catch (e) {}
        return false;
    }

    function advanceToNextPortionInSidebar() {
        const now = Date.now();
        if (now - lastSidebarClickTs < 3000) return false;

        const containers = querySelectorAllShadows(
            'nav, aside, [class*="sidebar" i], [class*="toc" i], [class*="drawer" i], [class*="course" i], [class*="curriculum" i], [class*="module" i]'
        );
        const itemSelector = 'a, button, [role="button"], [role="treeitem"], li[tabindex], [class*="item" i], [class*="topic" i], [class*="lesson" i]';
        const seen = new Set();
        const items = [];

        for (const container of containers) {
            const found = querySelectorAllShadows(itemSelector, container);
            for (const el of found) {
                if (seen.has(el)) continue;
                seen.add(el);
                if (!isVisible(el)) continue;
                const text = (el.textContent || '').trim();
                if (text.length <= 2) continue;
                const rect = el.getBoundingClientRect();
                if (rect.left < window.innerWidth * 0.45 && rect.width > 40 && rect.height > 16) {
                    items.push(el);
                }
            }
        }

        if (items.length === 0) return false;

        const activeIndex = items.findIndex(isSidebarItemActive);
        if (activeIndex === -1) return false;

        const activeItem = items[activeIndex];
        for (let i = activeIndex + 1; i < items.length; i++) {
            const candidate = items[i];
            if (isDisabled(candidate)) continue;
            if (activeItem.contains(candidate) || candidate.contains(activeItem)) continue;

            simulateClick(candidate);
            lastSidebarClickTs = Date.now();
            console.log("Auto-clicked next portion in sidebar:", (candidate.textContent || '').trim().slice(0, 60));
            return true;
        }
        return false;
    }

    function handlePortionComplete() {
        const now = Date.now();
        if (now - reachedBottomAt < 1200) return;
        if (hasVisibleUnfinishedVideo()) return;
        if (hasEnabledVisibleSubmit()) return;
        if (now - lastActionTime < 800) return;

        if (clickNextPortionInPage()) {
            return;
        }

        if (!portionDoneSent) {
            portionDoneSent = true;
            if (window !== window.top) {
                try {
                    window.top.postMessage({ type: 'AUTO_NETACAD_PORTION_DONE' }, '*');
                } catch (e) {}
            } else {
                advanceToNextPortionInSidebar();
            }
            setTimeout(() => { portionDoneSent = false; }, 4000);
        }
    }

    if (window === window.top) {
        window.addEventListener('message', (event) => {
            if (event?.data?.type === 'AUTO_NETACAD_PORTION_DONE') {
                advanceToNextPortionInSidebar();
            }
        });
    }

    function handleVideos() {
        // Click Brightcove/Video.js big play overlays once to initialize lazy-loaded videos
        const playButtons = querySelectorAllShadows('.vjs-big-play-button');
        for (const btn of playButtons) {
            if (!isVisible(btn) || btn.dataset.autoPlayClicked === 'true') continue;
            btn.dataset.autoPlayClicked = 'true';
            simulateClick(btn);
        }

        const videos = querySelectorAllShadows('video');
        const now = Date.now();

        for (const video of videos) {
            if (!video || video.ended) continue;
            if (!isVisible(video) && video.readyState === 0) continue;

            const srcKey = video.currentSrc || video.src || 'default';
            try { video.muted = true; } catch (e) {}

            if (Number.isFinite(video.duration) && video.duration > 0.5) {
                const targetTime = Math.max(0, video.duration - 0.35);

                if (video.dataset.autoSeekedSrc !== srcKey) {
                    if (video.currentTime < targetTime) {
                        try { video.currentTime = targetTime; } catch (e) {}
                    }
                    video.dataset.autoSeekedSrc = srcKey;
                    try { video.play().catch(() => {}); } catch (e) {}
                    console.log("Auto-seeked video to near end:", targetTime.toFixed(2), "/", video.duration.toFixed(2));
                } else if (video.paused && !video.ended) {
                    const lastPlayTs = Number(video.dataset.autoPlayTs || 0);
                    if (now - lastPlayTs > 600) {
                        video.dataset.autoPlayTs = String(now);
                        try { video.play().catch(() => {}); } catch (e) {}
                    }
                }
            } else if (!video.dataset.autoLoadTriggered) {
                video.dataset.autoLoadTriggered = 'true';
                try { video.play().catch(() => {}); } catch (e) {}
            }
        }
    }

    function findScrollContainer() {
        const scrollingEl = document.scrollingElement;
        if (scrollingEl && scrollingEl.scrollHeight > scrollingEl.clientHeight + 50 && window.innerWidth > 300) {
            return { isWindow: true, el: scrollingEl };
        }

        const excludeRegex = /sidebar|drawer|nav|menu|toc/i;
        const allNodes = querySelectorAllShadows('*');
        let bestCandidate = null;
        let bestScrollHeight = 0;

        for (const el of allNodes) {
            if (!el || el.nodeType !== Node.ELEMENT_NODE) continue;
            if (el.tagName === 'NAV' || el.getAttribute('role') === 'navigation') continue;
            const classAndId = `${typeof el.className === 'string' ? el.className : ''} ${el.id || ''}`;
            if (excludeRegex.test(classAndId)) continue;
            if (!isVisible(el)) continue;
            if (el.scrollHeight <= el.clientHeight + 50) continue;
            if (el.clientWidth <= window.innerWidth * 0.4) continue;

            let overflowY = '';
            try {
                overflowY = window.getComputedStyle(el).overflowY;
            } catch (e) {
                continue;
            }
            if (overflowY !== 'auto' && overflowY !== 'scroll' && overflowY !== 'overlay') continue;

            if (el.scrollHeight > bestScrollHeight) {
                bestScrollHeight = el.scrollHeight;
                bestCandidate = el;
            }
        }

        return bestCandidate ? { isWindow: false, el: bestCandidate } : null;
    }

    function hasVisibleUnfinishedVideo() {
        const videos = querySelectorAllShadows('video');
        for (const video of videos) {
            if (!video || video.ended) continue;
            const rect = video.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0 && rect.top < window.innerHeight && rect.bottom > 0) {
                return true;
            }
        }
        return false;
    }

    function hasEnabledVisibleSubmit() {
        const submitRegex = /^(submit|submit\s+answer|submit\s+quiz|submit\s+assessment|finish|finish\s+attempt)$/i;
        const buttons = querySelectorAllShadows('button, [role="button"]');
        for (const btn of buttons) {
            if (!isVisible(btn) || isDisabled(btn)) continue;
            const text = (btn.textContent || '').trim();
            if (text.toLowerCase().includes('skip')) continue;
            const isSubmitSelector = btn.matches?.('.submit-button, .adaptive-assessment-submit, .btn__cluster-container button');
            if (isSubmitSelector || submitRegex.test(text)) {
                return true;
            }
        }
        return false;
    }

    function autoScrollPage() {
        if (window.location.href !== lastScrollUrl) {
            lastScrollUrl = window.location.href;
            reachedBottom = false;
            reachedBottomAt = 0;
            portionDoneSent = false;
            lastScrollHeight = 0;
        }

        const now = Date.now();
        if (now - lastScrollTime < 450) return;
        if (now - lastActionTime < 600) return;
        if (hasVisibleUnfinishedVideo()) return;
        if (hasEnabledVisibleSubmit()) return;

        const container = findScrollContainer();
        if (!container) return;

        const { scrollTop, clientHeight, scrollHeight } = container.el;
        if (scrollHeight > lastScrollHeight + 150 || scrollTop < 50) {
            reachedBottom = false;
            reachedBottomAt = 0;
            portionDoneSent = false;
        }
        lastScrollHeight = scrollHeight;

        if (reachedBottom) {
            handlePortionComplete();
            return;
        }
        if (scrollTop + clientHeight >= scrollHeight - 10) {
            reachedBottom = true;
            reachedBottomAt = Date.now();
            return;
        }

        const step = Math.max(250, Math.floor(clientHeight * 0.65));
        if (container.isWindow) {
            window.scrollBy({ top: step, behavior: 'smooth' });
        } else {
            container.el.scrollBy({ top: step, behavior: 'smooth' });
        }
        lastScrollTime = now;
    }

    function runAllChecks() {
        findAndClickHighlightedAnswers();
        clickConfirm();
        clickSubmitAndNext();
        handleVideos();
        autoScrollPage();
    }

    setInterval(runAllChecks, 200);
})();
