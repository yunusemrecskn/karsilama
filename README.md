<div align="center">

# 🛬 Karşılama — Airport Meet & Greet Team App

**Real-time PWA for an airport meet-and-greet team: Excel/PDF/photo list import, live job board on Firestore, Gemini OCR.**

![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?style=for-the-badge&logo=javascript&logoColor=white) ![Firebase](https://img.shields.io/badge/Firebase-FFCA28?style=for-the-badge&logo=firebase&logoColor=white) ![PWA](https://img.shields.io/badge/PWA-5A0FC8?style=for-the-badge&logo=pwa&logoColor=white) ![Gemini](https://img.shields.io/badge/Gemini-8E75B2?style=for-the-badge&logo=googlegemini&logoColor=white) ![2026](https://img.shields.io/badge/2026-2ea44f?style=for-the-badge)

</div>

---

## 📖 Overview

A mobile-first progressive web app I built for the six-person airport team I worked with: it imports transfer lists (several Excel formats, PDFs or a **photo of the list read by Gemini**), turns them into jobs and syncs them live between every phone through Firestore.

## ✨ Features

- Importers for 5 different list formats + image OCR via Firebase AI Logic (Gemini)
- Live job board, per-job stages (picked up → parking → vehicle → departed) and passenger check-off
- Who-is-online presence bar, light / dark theme, accordion cards, offline-capable service worker
- Flight status shortcuts (FlightAware / airline), editable ETA

## 🚀 Getting Started

```bash
# fill app/config.js with your own Firebase project (see KURULUM.md)
firebase deploy --only hosting
```

## 📁 Project Structure

```text
karsilama/
├── app/
│   ├── js/
│   ├── config.js
│   ├── icon-192.png
│   ├── icon-512.png
│   ├── icon.svg
│   ├── index.html
│   ├── manifest.json
│   ├── style.css
│   └── sw.js
├── worker/
│   └── worker.js
├── .firebaserc
├── baslat.bat
├── firebase.json
├── firestore.rules
└── KURULUM.md
```

## 🎓 Context

Freelance / work project, September–October 2026. Keys, team key and all passenger data removed.

---

<div align="center">

Made by **[Yunus Emre Coşkun](https://github.com/yunusemrecskn)** · Computer Engineering @ Fatih Sultan Mehmet Vakıf University

</div>
