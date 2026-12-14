# 2FLY STAFF V3 (internal debug)
Web source 3201724dae034776bf2851ececa2f8ef6d301f72 (December 15, 2026 Manila).
Preserves current production web navigation and permissions, including separate Orders / Orders New Operation, tracking and in-app Dispatch proof features. Existing Supabase backend; no migrations executed by this build.
Known blocker: Dispatch worker checked-in ALLOWED_ORIGINS excludes Capacitor HTTPS localhost. Do not bypass CORS; owner must authorize and deploy a scoped worker configuration before Android proof integration can be validated. Browser workflow unchanged.
Build: Node 22, Java 21, SDK 36; npm install && npm run android; then Android Gradle assembleDebug.
Debug signing may differ from V2. Uninstall V2 only if Android reports incompatible signatures; local unsaved data/session will be cleared. Do not distribute until device, login, roles, payment and live Dispatch checks pass. Native push notifications and consistent release signing are not implemented.
