# Programas Mobile Android (100% Natif Flutter • CROU Korhogo)

Application Android **100% native en Flutter & Dart** (`ci.crouk.programas`), sans WebView ni navigateur embarqué, connectée directement aux API temps réel de Programas (`https://programas-upgc.metroone110.workers.dev`).

## Architecture Native

- **Authentification complète** (`lib/services/auth_service.dart`) : Connexion E-mail / Matricule, Code OTP 6 chiffres par e-mail, Inscription avec OCR photo carte étudiante (`/api/gemini/scan-student-card`), Récupération de compte, Connexion Administrateur CROU (`/api/admin/login`).
- **Sécurité & Stockage** (`lib/services/pin_crypto.dart`) : Stockage chiffré Android (`FlutterSecureStorage` + `EncryptedSharedPreferences`), vérification Proof-of-Work SHA-256 anti-bot et hachage PIN **PBKDF2-HMAC-SHA256** (150 000 itérations) identique au serveur.
- **Billetterie, QR Dynamique & NFC** (`lib/screens/tickets_screen.dart`, `lib/screens/home_screen.dart`) : QR code rotatif signé HMAC toutes les 30 s (`/api/tickets/live-qr`), achat DexPay / Wave / Mobile Money, transfert atomique entre matricules (`/api/tickets/transfer`), reçus PDF/récapitulatifs, écriture de badge/sticker NFC (`MAT:...`).
- **Portail Contrôleur CROU** (`lib/screens/admin_screen.dart`) : Lecteur caméra QR (`mobile_scanner`), lecteur NFC tourniquet (`nfc_manager`), bilan journalier et clôture de service, gestion des plats du menu, gestion des comptes étudiants et journal des fraudes.

## Générer votre clé de signature Play Store (1 seule fois)

Dans le dossier `flutter_app/` :

```bash
keytool -genkey -v \
  -keystore upload-keystore.jks \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -alias programas-release
```

Copiez ensuite `android/key.properties.example` vers `android/key.properties` et renseignez vos mots de passe (ne jamais commiter `.jks` ni `key.properties` dans Git).

## Compiler l'APK et le fichier Play Store (.AAB)

### En local (avec Flutter 3.29+ & Android SDK)

```bash
cd flutter_app
flutter pub get
flutter analyze
flutter test
flutter build apk --release
flutter build appbundle --release
```

Fichiers générés :
- APK installable directement sur Android : `build/app/outputs/flutter-apk/app-release.apk`
- Bundle signé Google Play Store : `build/app/outputs/bundle/release/app-release.aab`

### Dans le cloud via GitHub Actions

Le workflow `.github/workflows/flutter-android-release.yml` compile automatiquement l'APK (et l'AAB signé si les secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_STORE_PASSWORD`, `ANDROID_KEY_PASSWORD`, `ANDROID_KEY_ALIAS` sont définis dans GitHub → Settings → Secrets → Actions).
