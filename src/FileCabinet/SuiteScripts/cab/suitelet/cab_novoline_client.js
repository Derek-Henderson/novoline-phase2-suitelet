/**
 * EDIT REGISTRY
 * ================================================================
 * v1.0 (2026-04-13): Initial Client Script - Phase 1 MVP
 * - Bridges the NovoLine browser UI to the Suitelet server
 * - All data requests go through novolineAPI object
 * - POST requests to the Suitelet URL with JSON payloads
 * - Handles loading states, errors, and retries
 * - Replaces the old browser-memory and local-server data layer
 *
 * v2.0 (2026-04-14): Phase 2 - Refactored for cab_ naming convention
 * - Renamed from novoline_client.js to cab_novoline_client.js
 * - Matched cabinovo/netsuite-customization repo structure
 * - novolineAPI now reads permissions from NOVOLINE_CONFIG.permissions
 * - Added getCurrentUser().permissions to expose role tags to UI
 * - Added getPermissions() convenience method
 * - Added hasPermission(tag) check for individual permission lookup
 * - Offline queue retry bumped from 30 to 60 retries (10 min window)
 * - Console logging includes permission count on startup
 * ================================================================
 *
 * @NApiVersion 2.1
 * @NScriptType ClientScript
 * @NModuleScope SameAccount
 *
 * WHAT THIS FILE DOES (for Derek):
 * ================================
 * This is the "bridge" between what the worker sees on screen and
 * what happens in NetSuite behind the scenes. When a worker taps
 * "Start" on a work order, this script:
 *
 * 1. Shows a loading spinner so the worker knows something is happening
 * 2. Sends the request to the Suitelet (which talks to the DAO)
 * 3. Gets the response back (success or error)
 * 4. Updates the screen to reflect the change
 *
 * It also handles situations like:
 * - Factory Wi-Fi drops mid-request (queues and retries)
 * - NetSuite is slow to respond (shows "please wait")
 * - Something goes wrong (shows a clear error message)
 *
 * The standalone NovoLine app did all its data work in browser memory.
 * This script replaces that with real NetSuite calls, but the worker
 * sees the exact same buttons and feedback.
 *
 * WHY A CLIENT SCRIPT?
 * NetSuite has a special script type called "Client Script" that runs
 * in the worker's browser (not on the server). It's the only script
 * type that can interact with the page the worker sees. We use it to
 * create the novolineAPI object that the UI JavaScript calls.
 */
define([
    'N/currentRecord',
    'N/url',
    'N/https',
    'N/log'
], (currentRecord, url, https, log) => {

    /**
     * pageInit: Runs when the Suitelet page loads.
     *
     * This is where we set up the novolineAPI object on the window
     * so the NovoLine UI JavaScript can call it. The UI doesn't know
     * or care that it's talking to NetSuite -- it just calls
     * novolineAPI.getWorkOrders() and gets data back.
     *
     * WHY window.novolineAPI?
     * The UI JavaScript (cab_novoline_app.js) runs in the browser but
     * is loaded as a separate file. It can't "import" this client script
     * directly because NetSuite's module system (AMD/define) only works
     * server-side. By putting novolineAPI on the window object, we make
     * it available to any JavaScript running on the page -- like a
     * global variable that the app JS can call.
     */
    function pageInit(context) {
        // The Suitelet injects NOVOLINE_CONFIG into the page with the
        // Suitelet URL, user info, and permissions. We use that URL for
        // all API calls and those permissions for access control.
        const config = window.NOVOLINE_CONFIG || {};

        /**
         * novolineAPI: The data layer the UI calls.
         *
         * Every function sends a POST to the Suitelet with an "action"
         * field that tells the server what to do. The Suitelet routes
         * the action to the DAO, which reads/writes NetSuite records.
         *
         * All functions are async (return Promises) so the UI can show
         * loading spinners while waiting for NetSuite to respond.
         */
        window.novolineAPI = {

            /**
             * Fetch work orders with optional filters.
             * Used by: Work Orders tab, Floor Plan, Andon board
             */
            getWorkOrders: async function(filters) {
                return await postToSuitelet({
                    action:  'getWorkOrders',
                    filters: filters || {}
                });
            },

            /**
             * Fetch a single work order's full details.
             * Used by: WO detail popup
             */
            getWorkOrder: async function(nsWorkOrderId) {
                return await postToSuitelet({
                    action:        'getWorkOrder',
                    nsWorkOrderId: nsWorkOrderId
                });
            },

            /**
             * Generate all work orders for a new build.
             * Used by: New Build tab
             */
            createBuild: async function(buildConfig) {
                return await postToSuitelet({
                    action:      'createBuild',
                    buildConfig: buildConfig
                });
            },

            /**
             * Change a work order's status.
             * Used by: Start, Done, QC Pass, Block, Unblock buttons
             */
            updateStatus: async function(nsWorkOrderId, novolineWO, newStatus) {
                return await postToSuitelet({
                    action:        'updateStatus',
                    nsWorkOrderId: nsWorkOrderId,
                    novolineWO:    novolineWO,
                    newStatus:     newStatus,
                    timestamp:     new Date().toISOString(),
                    worker:        config.user ? config.user.name : 'Unknown'
                });
            },

            /**
             * Complete a work order and post labour.
             * Used by: QC Pass on final inspection
             */
            completeOperation: async function(params) {
                return await postToSuitelet({
                    action:        'completeOperation',
                    nsWorkOrderId: params.nsWorkOrderId,
                    novolineWO:    params.novolineWO,
                    completedAt:   new Date().toISOString(),
                    labourHours:   params.labourHours,
                    crewSize:      params.crewSize,
                    personHours:   params.personHours,
                    worker:        config.user ? config.user.name : 'Unknown',
                    qcPassed:      params.qcPassed,
                    notes:         params.notes || ''
                });
            },

            /**
             * Upload a QC photo and attach it to a work order.
             * Used by: Photo capture modal
             */
            attachPhoto: async function(params) {
                return await postToSuitelet({
                    action:        'attachPhoto',
                    nsWorkOrderId: params.nsWorkOrderId,
                    novolineWO:    params.novolineWO,
                    filename:      params.filename,
                    mimeType:      params.mimeType || 'image/jpeg',
                    base64Data:    params.base64Data
                });
            },

            /**
             * Get all station statuses for the floor plan and Andon board.
             * Used by: Floor Plan tab, Andon tab (every 5 seconds)
             */
            getStationStatus: async function(buildName) {
                return await postToSuitelet({
                    action:    'getStationStatus',
                    buildName: buildName || ''
                });
            },

            /**
             * Get dashboard data (build summaries and stats).
             * Used by: Dashboard tab
             */
            getDashboardData: async function() {
                return await postToSuitelet({
                    action: 'getDashboardData'
                });
            },

            /**
             * Get the current user's info including permissions.
             * Used by: UI to show who is logged in and check permissions
             *
             * WHY PERMISSIONS HERE?
             * The Suitelet builds the permissions array server-side
             * (based on the user's NetSuite role) and passes it via
             * NOVOLINE_CONFIG. This function makes those permissions
             * available to the UI so it can show/hide elements.
             */
            getCurrentUser: function() {
                const user = config.user || { name: 'Unknown', role: 'Unknown' };
                // Merge permissions into the user object so the UI
                // has a single source of truth for "who am I and what
                // can I do?"
                user.permissions = config.permissions || [];
                return user;
            },

            /**
             * Get just the permissions array.
             * Used by: applyPermissions() in cab_novoline_app.js
             *
             * Returns tags like ['supervisor', 'grp_wc_all'] or
             * ['shop_floor', 'grp_wc_A2D01', 'grp_wc_A2D02'].
             */
            getPermissions: function() {
                return config.permissions || [];
            },

            /**
             * Check if the current user has a specific permission tag.
             * Used by: UI to gate individual actions
             *
             * Example: novolineAPI.hasPermission('supervisor')
             *          novolineAPI.hasPermission('grp_wc_A2D05')
             */
            hasPermission: function(tag) {
                const perms = config.permissions || [];
                return perms.includes(tag);
            },

            /**
             * Get the NovoLine configuration.
             * Used by: System tab, version display
             */
            getConfig: function() {
                return config;
            }
        };

        // ----------------------------------------------------------------
        // OFFLINE QUEUE (for factory Wi-Fi drops)
        // ----------------------------------------------------------------
        // If a request fails due to network issues, we store it in a
        // queue and retry when connectivity returns. This prevents
        // workers from losing their Start/Done taps during Wi-Fi blips.

        window.novolineOfflineQueue = [];

        /**
         * postToSuitelet: Send a POST request to the Suitelet.
         *
         * This is the core communication function. Every API call above
         * ends up here. It sends JSON to the Suitelet URL and parses
         * the JSON response.
         *
         * WHY POST AND NOT GET?
         * POST lets us send structured JSON data in the request body.
         * GET only allows data in the URL (query string), which has
         * length limits and can't handle complex filter objects.
         *
         * WHY fetch() AND NOT N/https?
         * The N/https module is a NetSuite server-side module. It works
         * in Suitelets and Scheduled Scripts but not in the browser.
         * In the browser, we use the standard fetch() API that every
         * modern browser supports. This is the same fetch() you'd use
         * in any web application.
         */
        async function postToSuitelet(payload) {
            const suiteletUrl = config.suiteletUrl;

            if (!suiteletUrl) {
                return {
                    success: false,
                    error: 'Suitelet URL not configured. Check NOVOLINE_CONFIG.'
                };
            }

            try {
                const response = await fetch(suiteletUrl, {
                    method:  'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body:    JSON.stringify(payload)
                });

                if (!response.ok) {
                    throw new Error(`Server returned ${response.status}: ${response.statusText}`);
                }

                const result = await response.json();
                return result;

            } catch (e) {
                // Network error -- queue for retry if it's a write operation
                if (isWriteAction(payload.action)) {
                    window.novolineOfflineQueue.push({
                        payload:   payload,
                        timestamp: new Date().toISOString(),
                        retries:   0
                    });
                    console.warn(`[NovoLine] Queued offline: ${payload.action} (${window.novolineOfflineQueue.length} pending)`);
                }

                return {
                    success: false,
                    error:   `Network error: ${e.message}. ${isWriteAction(payload.action) ? 'Queued for retry.' : ''}`,
                    offline: true
                };
            }
        }

        /**
         * isWriteAction: Check if an action modifies data.
         * Write actions get queued for offline retry.
         * Read actions just fail (the user can refresh).
         */
        function isWriteAction(action) {
            return ['updateStatus', 'completeOperation', 'attachPhoto', 'createBuild'].includes(action);
        }

        /**
         * Retry offline queue every 10 seconds.
         * When Wi-Fi comes back, queued actions get sent automatically.
         *
         * WHY 60 RETRIES?
         * 60 retries x 10 seconds = 10 minutes. Factory Wi-Fi drops
         * are usually brief (a minute or two when the router bounces).
         * 10 minutes gives plenty of buffer. If the connection is down
         * longer than that, something bigger is wrong and the worker
         * should escalate to IT.
         */
        setInterval(async () => {
            if (window.novolineOfflineQueue.length === 0) return;

            // Try the oldest queued item
            const item = window.novolineOfflineQueue[0];
            try {
                const result = await postToSuitelet(item.payload);
                if (result.success || !result.offline) {
                    // Success or non-network error: remove from queue
                    window.novolineOfflineQueue.shift();
                    console.log(`[NovoLine] Offline queue flushed: ${item.payload.action}`);
                }
            } catch (e) {
                item.retries++;
                if (item.retries > 60) {
                    // Give up after 10 minutes of retrying (60 x 10s)
                    window.novolineOfflineQueue.shift();
                    console.error(`[NovoLine] Gave up on queued action: ${item.payload.action}`);
                }
            }
        }, 10000);

        // Log startup
        const permCount = (config.permissions || []).length;
        console.log(`[NovoLine] Client script loaded. Suitelet: ${suiteletUrl}`);
        console.log(`[NovoLine] User: ${config.user ? config.user.name : 'Unknown'} (${permCount} permissions)`);
        console.log(`[NovoLine] Version: ${config.novolineVersion} / Suitelet ${config.suiteletVersion}`);
    }

    return { pageInit };
});
