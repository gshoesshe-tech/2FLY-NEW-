# 2FLY STAFF Android (internal debug build)
Run from this folder: npm install, then npm run android.
Requires Node 22+, Java 21 and Android SDK 36. On Windows run android\gradlew.bat -p android assembleDebug after setup.
APK: android/app/build/outputs/apk/debug/app-debug.apk.
The build packages root web files, adds a permission-aware Payments navigation item only in the APK, and uses the existing Supabase project. No database migrations. No PWA changes. Internet required. Debug APK only; do not distribute to staff until permissions, authentication, OCR, upload, payment and packing checks pass. Use approved test records only; this is the live backend.
