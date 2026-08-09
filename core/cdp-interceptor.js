/**
 * Web Automation Toolkit — CDP Interceptor
 * ===========================================
 * Deep network capture via Chrome Debugger Protocol.
 * Captures response bodies, POST data, bypasses CORS.
 * Adapted from vibeclaw_extension/tools/trigger-intercept.js.
 */

/**
 * Intercept network traffic via CDP on specified tab
 * @param {object} args - { tabId, url, urlFilter, timeout, waitForResponse }
 * @returns {Promise<object>} Intercepted requests + responses
 */
export async function interceptTraffic(args) {
    const { tabId, url, urlFilter, timeout = 15000, waitForResponse = true } = args;
    if (!tabId) return { error: 'tabId is required' };

    const intercepted = [];
    const debugTarget = { tabId };
    let debuggerAttached = false;

    try {
        await chrome.debugger.attach(debugTarget, '1.3');
        debuggerAttached = true;

        await chrome.debugger.sendCommand(debugTarget, 'Network.enable', {
            maxTotalBufferSize: 10 * 1024 * 1024,
            maxResourceBufferSize: 5 * 1024 * 1024
        });

        const requestMap = new Map();
        const urlFilterRegex = urlFilter ? new RegExp(urlFilter, 'i') : null;

        const onEvent = async (source, method, params) => {
            if (source.tabId !== tabId) return;

            if (method === 'Network.requestWillBeSent') {
                const reqUrl = params.request.url;
                if (!urlFilterRegex || urlFilterRegex.test(reqUrl)) {
                    requestMap.set(params.requestId, {
                        url: reqUrl,
                        method: params.request.method,
                        headers: params.request.headers,
                        postData: params.request.postData || null,
                        timestamp: params.timestamp
                    });
                }
            }

            if (method === 'Network.responseReceived') {
                const reqData = requestMap.get(params.requestId);
                if (reqData) {
                    reqData.status = params.response.status;
                    reqData.statusText = params.response.statusText;
                    reqData.responseHeaders = params.response.headers;
                    reqData.mimeType = params.response.mimeType;
                }
            }

            if (method === 'Network.loadingFinished' && waitForResponse) {
                const reqData = requestMap.get(params.requestId);
                if (reqData) {
                    try {
                        const body = await chrome.debugger.sendCommand(debugTarget, 'Network.getResponseBody', {
                            requestId: params.requestId
                        });
                        reqData.responseBody = body.body?.substring(0, 10000) || '';
                        reqData.bodyBase64 = body.base64Encoded || false;
                    } catch (e) {
                        reqData.responseBody = `(Error: ${e.message})`;
                    }
                    intercepted.push(reqData);
                }
            }
        };

        chrome.debugger.onEvent.addListener(onEvent);

        if (url) {
            await chrome.debugger.sendCommand(debugTarget, 'Page.enable', {});
            await chrome.debugger.sendCommand(debugTarget, 'Page.navigate', { url });
        }

        await new Promise(resolve => setTimeout(resolve, timeout));
        chrome.debugger.onEvent.removeListener(onEvent);

        return {
            url,
            interceptedCount: intercepted.length,
            requests: intercepted.slice(0, 50).map(r => ({
                url: r.url,
                method: r.method,
                status: r.status,
                mimeType: r.mimeType,
                postData: r.postData?.substring(0, 1000) || null,
                responseBody: r.responseBody?.substring(0, 5000) || null,
                responseHeaders: r.responseHeaders
            }))
        };

    } catch (error) {
        return {
            error: error.message,
            hint: error.message.includes('Another debugger')
                ? 'Close DevTools on target tab first.'
                : 'Ensure "debugger" permission in manifest.json.'
        };
    } finally {
        if (debuggerAttached) {
            try { await chrome.debugger.detach(debugTarget); } catch (e) { /* ignore */ }
        }
    }
}

/**
 * Capture response body for a single request via CDP
 */
export async function captureResponseBody(tabId, requestId) {
    const debugTarget = { tabId };
    let attached = false;
    try {
        await chrome.debugger.attach(debugTarget, '1.3');
        attached = true;
        const body = await chrome.debugger.sendCommand(debugTarget, 'Network.getResponseBody', { requestId });
        return body;
    } catch (e) {
        return { error: e.message };
    } finally {
        if (attached) {
            try { await chrome.debugger.detach(debugTarget); } catch (e) { /* ignore */ }
        }
    }
}
