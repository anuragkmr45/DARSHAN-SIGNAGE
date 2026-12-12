# Default-only offline restart

A paired Player can retain one previously accepted default across an offline restart. This does not authorize scheduled or Live playback and does not renew a backend or playback lease.

The Player creates a durable `offlineDefaultReceipt` only after a fresh authenticated control selects the exact default media/version, its resolved definition is accepted, and the immutable bytes have a verified protection pin. The receipt binds the authority watermark, delivered definition and the current device, certificate/key, pairing credential, validated server, endpoint and TLS identity. Physical cache paths and expiring media URLs are not authorization inputs.

The state record also requires an exact, independently published `.offline-default-receipt-v1.json` witness in the cache root. Its fixed path is retired synchronously before a newer selection/withdrawal proceeds. Therefore a failed asynchronous state/floor rename cannot revive the previous receipt on restart. Unknown or locked witness files are retained and block the transition; they are never overwritten to manufacture admission.

On restart the normal identity and authority fences stay active. A matching state record and witness can rehydrate only that default through the existing cache verification and read-guard/pin path. The renderer receives it through `offlineDefaultAllowed`; the ordinary content owner remains blocked. Missing or damaged bytes, identity or definition drift, a newer authority/negative floor, an empty selection, default replacement or rejected authentication prevents reuse. Generation and ownership checks apply again after asynchronous verification and before renderer delivery.

Profiles containing only legacy `default-media.json` or an authority watermark need one successful online bootstrap to create the receipt. Their cached metadata is not retroactively promoted to a durable authorization. An unsuccessful receipt write leaves online playback available but does not promise offline restart playback.

The existing warm-process default retention behavior is preserved. A cold offline restart is a separate scenario from continuing an already running default after a network interruption. Native installed playback, close/reopen, autostart and offline qualification must use the exact changed Player artifact; Linux fixtures do not qualify those Windows scenarios.

The disconnected public display shows the accepted default or branded empty state with the last acknowledged heartbeat. It hides the operational connectivity banner only for those presentations. Lock reasons remain available in status and diagnostics; scheduled and Live connectivity behavior and all underlying authorization checks remain unchanged.

If storage prevents both witness retirement and state persistence, the running process fences playback and reports an operator-recovery error. No software-only offline guarantee is claimed across power loss when no durable revocation write can succeed. Restore storage and perform online revalidation before relying on offline restart after that error.
