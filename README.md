# Open Immersive Translator

Read websites and documents with the original text and translation side by side.

## Install

Requirements: Node.js **22.22.2+** and npm.

```sh
git clone https://github.com/Syndr0/open-immersive-translator.git
cd open-immersive-translator
npm ci
cp -n .env.example .env
npm run build
npm start
```

Open **http://127.0.0.1:8787** for documents. For websites, open `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and select `apps/extension/dist`. Next time, run `npm start` in the project folder to start the app again.

Once installed, choose a language and upload a document, or click **Translate** on a website.

On a Mac, `npm run desktop` opens documents as an app with a menu-bar icon: drop files on it to translate them, and choose the service, model and target language from its menu. `npm run desktop:package` builds the `.app`; see [the desktop app](apps/desktop/README.md).

The free Google option needs no API key or local model. It sends text to Google and uses an unofficial service whose availability can change. To use another translation service, see [setup](docs/setup.md).
