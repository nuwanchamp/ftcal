# Vecta Form — Flutter Mobile & Firebase App Distribution (`ftcal-c0f1f`)

This folder wraps the Vecta Form 3D anatomy web app in an Android/iOS Flutter shell configured for your Firebase project **FTCAL** (`ftcal-c0f1f`, Project number `514590928337`) — without Cloud Firestore.

## 1. Register Your App in Firebase (`ftcal-c0f1f`)

Because `ftcal-c0f1f` currently has no apps registered, choose one of these:

- **Recommended (CLI):**
  ```bash
  cd flutter_app
  flutter create . --project-name vecta_form_mobile --org com.vectaform.app
  flutter pub get
  dart pub global activate flutterfire_cli
  flutterfire configure --project=ftcal-c0f1f
  ```
  This registers your Android/iOS apps in **FTCAL**, downloads `android/app/google-services.json`, and generates `lib/firebase_options.dart`.

- **Manual (Firebase Console):**
  1. Open **FTCAL (`ftcal-c0f1f`) → Project settings → Your apps**.
  2. Click the **Flutter** icon (or **Android** icon) and use package name `com.vectaform.app`.
  3. Place the downloaded `google-services.json` inside `flutter_app/android/app/`.
  4. Note your **Android App ID** (`1:514590928337:android:...`) for App Distribution below.

After running `flutterfire configure`, update `flutter_app/lib/main.dart` to import `firebase_options.dart` and call:
```dart
await Firebase.initializeApp(options: DefaultFirebaseOptions.currentPlatform);
```

## 2. Enable Firebase App Distribution

1. In Firebase Console for **FTCAL (`ftcal-c0f1f`)**, go to **Release & Monitor → App Distribution** and click **Get started**.
2. Create a tester group named `testers` and add your tester email(s).

## 3. Build & Distribute Manually (Android)

```bash
flutter build apk --release --dart-define=APP_URL=https://ais-pre-kwn54ro4cglgs4pyhtzpx5-969863712556.europe-west2.run.app
firebase appdistribution:distribute build/app/outputs/flutter-apk/app-release.apk \
  --app 1:514590928337:android:<YOUR_ANDROID_APP_HASH> \
  --groups testers \
  --release-notes "Initial Vecta Form build"
```

## 4. Automated GitHub Actions Release

Add these Repository Secrets in GitHub (**Settings → Secrets and variables → Actions**):

- `FIREBASE_APP_ID` — Android App ID from **FTCAL (`ftcal-c0f1f`) → Project settings → Your apps** (`1:514590928337:android:...`)
- `FIREBASE_SERVICE_ACCOUNT` — JSON key for a service account in project `ftcal-c0f1f` with the **Firebase App Distribution Admin** role
- `APP_URL` — (Optional) Production URL of the deployed Vecta Form web app

Push to `main` (or run the workflow manually under **Actions**) to build a release APK and publish it directly to the `testers` group in Firebase App Distribution.

> Never commit `google-services.json`, service account JSON keys, or release signing keystores to Git.
