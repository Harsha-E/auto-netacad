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
        try { element.click(); } catch(e) {}
    }

    function querySelectorAllShadows(selector, root = document) {
        const results = [];
        const elements = root.querySelectorAll(selector);
        results.push(...Array.from(elements));
        const allNodes = root.querySelectorAll('*');
        for (const node of allNodes) {
            if (node.shadowRoot) {
                results.push(...querySelectorAllShadows(selector, node.shadowRoot));
            }
        }
        return results;
    }

    let lastActionTime = 0; // track when we last interacted with an answer or confirm

    function findAndClickVuBuddyAnswer() {
        // Get all questions on the page. NetAcad usually groups options under a common parent
        const allOptions = querySelectorAllShadows('.js-mcq-item:not([data-auto-clicked])');
        if (allOptions.length === 0) return;

        // Group options by their parent element (so we process one question at a time)
        const groups = new Map();
        allOptions.forEach(opt => {
            const parent = opt.parentElement;
            if (!groups.has(parent)) groups.set(parent, []);
            groups.get(parent).push(opt);
        });

        for (const [parent, options] of groups.entries()) {
            let targetOptions = [];

            for (const option of options) {
                const html = option.outerHTML.toLowerCase();
                
                // 1. Direct text match anywhere in the HTML string (bypasses shadow DOM/property issues)
                if (html.includes('vubuddy') || html.includes('correct')) {
                    targetOptions.push(option);
                    continue;
                }

                // 2. Inline background color match (if VuBuddy directly modifies the style attribute)
                const inlineStyle = option.getAttribute('style') || '';
                if (inlineStyle.includes('background') || inlineStyle.includes('color')) {
                    targetOptions.push(option);
                    continue;
                }

                // 3. Look for ANY custom data- attributes injected by an extension
                const attrs = Array.from(option.attributes).map(a => a.name);
                const hasWeirdAttr = attrs.some(a => a.includes('vu') || a.includes('correct') || a.includes('answer'));
                if (hasWeirdAttr) {
                    targetOptions.push(option);
                    continue;
                }
            }

            // 4. "Odd One Out" Heuristic
            if (targetOptions.length === 0 && options.length > 1) {
                const lengths = options.map(opt => opt.innerHTML.length);
                const maxLength = Math.max(...lengths);
                const minLength = Math.min(...lengths);
                if (maxLength > minLength + 150) {
                    const opt = options.find(opt => opt.innerHTML.length === maxLength);
                    if (opt) targetOptions.push(opt);
                    console.log("Found answer using Odd-One-Out HTML length heuristic!");
                }
            }

            // 5. THE PSEUDO-ELEMENT CHECK (Because VuBuddy uses ::after)
            // Pseudo-elements don't exist in the DOM HTML, but we can read their CSS content!
            if (targetOptions.length === 0) {
                for (const option of options) {
                    const allNodesInOption = [option, ...querySelectorAllShadows('*', option)];
                    for (const node of allNodesInOption) {
                        if (node.nodeType === Node.ELEMENT_NODE) {
                            try {
                                const after = window.getComputedStyle(node, '::after').getPropertyValue('content') || '';
                                const before = window.getComputedStyle(node, '::before').getPropertyValue('content') || '';
                                
                                const combinedText = (after + " " + before).toLowerCase();
                                if (combinedText.includes('vubuddy') || combinedText.includes('correct')) {
                                    targetOptions.push(option);
                                    console.log("Found answer by reading ::after pseudo-element CSS!");
                                    break;
                                }
                            } catch(e) {}
                        }
                    }
                    if (targetOptions.length > 0) break;
                }
            }

            for (const targetOption of targetOptions) {
                const input = targetOption.querySelector('input') || targetOption.shadowRoot?.querySelector('input');
                const label = targetOption.querySelector('label') || targetOption.shadowRoot?.querySelector('label');
                
                // Check if already selected to prevent infinite loops on re-renders
                const isSelected = 
                    (input && input.checked) || 
                    targetOption.classList.contains('selected') || 
                    targetOption.classList.contains('checked') ||
                    targetOption.getAttribute('aria-checked') === 'true' || 
                    targetOption.getAttribute('aria-selected') === 'true';

                if (!isSelected) {
                    console.log("TARGET ACQUIRED! Clicking...");
                    targetOption.style.border = "5px solid red";
                    
                    if (input) {
                        simulateClick(input);
                    } else if (label) {
                        simulateClick(label);
                    } else {
                        simulateClick(targetOption);
                    }
                    lastActionTime = Date.now();
                } else {
                    targetOption.style.border = "5px solid green";
                }
                
                targetOption.setAttribute('data-auto-clicked', 'true');
            }
        }
    }

    function clickSubmit() {
        // Just a tiny 200ms delay to let the frontend framework process the state change.
        if (Date.now() - lastActionTime < 200) {
            return;
        }

        // Target both the normal question submit button and the final adaptive assessment submit button
        const submitBtns = querySelectorAllShadows('button.submit-button, button.adaptive-assessment-submit, .btn__cluster-container button');
        submitBtns.forEach(submitBtn => {
            
            // Only interact if the button is somewhat visible
            if (submitBtn.offsetWidth === 0 && submitBtn.offsetHeight === 0) return;

            // Check if it is natively disabled by the app (e.g., waiting for API or confirm checkbox)
            const isDisabled = submitBtn.disabled || 
                               submitBtn.hasAttribute('disabled') || 
                               submitBtn.getAttribute('aria-disabled') === 'true' || 
                               submitBtn.classList.contains('disabled') || 
                               submitBtn.classList.contains('is-disabled');

            // If it's disabled, DO NOT forcefully enable it, as that causes React to crash when clicked.
            // Wait for the app to naturally enable it once it's ready.
            if (isDisabled) return;

            if (!submitBtn.dataset.autoSubmitted) {
                // 1. Simulate standard clicks on the button
                simulateClick(submitBtn);

                console.log("Auto-clicked submit button");
                
                submitBtn.dataset.autoSubmitted = 'true';
                // Throttle to prevent crashing the browser with infinite clicks, 
                // Reduced to 1000ms as requested
                setTimeout(() => { if (submitBtn) delete submitBtn.dataset.autoSubmitted; }, 1000);
            }
        });
    }

    function forceCheckReactCheckbox(element) {
        if (!element) return;
        try {
            element.checked = true;
            // React 16+ overrides the default setter, we must call the native HTMLInputElement setter
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set;
            if (setter) setter.call(element, true);
            
            // Dispatch the events React listens to
            element.dispatchEvent(new Event('input', { bubbles: true }));
            element.dispatchEvent(new Event('change', { bubbles: true }));
            element.dispatchEvent(new Event('click', { bubbles: true }));
        } catch(e) {}
    }

    function clickConfirm() {
        const confirmCheckboxes = querySelectorAllShadows('#confirm-exam');
        if (confirmCheckboxes.length > 0) {
            const confirmCheckbox = confirmCheckboxes[0];
            
            // Only click if it's ACTUALLY unchecked by React
            if (confirmCheckbox && !confirmCheckbox.checked) {
                console.log("Auto-clicked confirm submission checkbox");
                
                // 1. Force the React state change which also dispatches the correct events
                forceCheckReactCheckbox(confirmCheckbox);
                
                lastActionTime = Date.now();
            }
        }
    }

    function runAllChecks() {
        findAndClickVuBuddyAnswer();
        clickSubmit();
        clickConfirm();
    }

    // Run extremely fast (every 200ms) to make it feel instantaneous.
    // 200ms is enough to let React render the next button, but fast enough
    // that the human eye won't perceive a delay.
    setInterval(runAllChecks, 200);

})();
