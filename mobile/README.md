# 2FLY STAFF V4 (internal debug)
Web source e92e846168a38408593e9f72c802506dbf3091f5 (December 18, 2026 Manila).
Packages the latest DIGIT code with AI Waybill Intake V1.1, Shipment Follow-ups, reviewed duplicate-safe batch booking intake, Late Input/Delayed flags at intake, exclusion of delivered orders from active priority queues, and earliest-payment-date order dates with manual override. Existing web permissions, Orders/New Operation, payment verification and packing rules remain unchanged.
Same Supabase backend; no live migrations or records modified by this build. Dispatch worker checked-in ALLOWED_ORIGINS excludes Capacitor HTTPS localhost. Do not bypass CORS; validate the proof feature before staff release. Native background push notifications are not implemented.
Build: Node 22, Java 21, SDK 36; npm install && npm run android && npm test; Android Gradle assembleDebug.
Internal debug signing may differ from the previous build. Verify on a test device before staff distribution; do not uninstall an existing app without preserving unsaved local data/session where possible. No production web or download-center changes.
