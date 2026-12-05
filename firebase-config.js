/**
 * Firebase Web SDK Configuration
 * ------------------------------
 * Replace the placeholder values below with your actual Firebase project settings
 * from: Firebase Console -> Project Settings -> General -> Your apps -> Web app.
 *
 * Note: These client-side keys are safe to host on GitHub Pages.
 * Protect your database by configuring Firebase Realtime Database Security Rules
 * (see README.md for the exact rules).
 */
window.FIREBASE_CONFIG = {
  apiKey: "YOUR_API_KEY",
  authDomain: "YOUR_PROJECT_ID.firebaseapp.com",
  databaseURL: "https://YOUR_PROJECT_ID-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "YOUR_PROJECT_ID",
  storageBucket: "YOUR_PROJECT_ID.firebasestorage.app",
  messagingSenderId: "YOUR_MESSAGING_SENDER_ID",
  appId: "YOUR_APP_ID"
};

window.isFirebaseConfigured = function () {
  const cfg = window.FIREBASE_CONFIG || {};
  return Boolean(
    cfg.apiKey &&
    !cfg.apiKey.includes("YOUR_") &&
    cfg.databaseURL &&
    !cfg.databaseURL.includes("YOUR_")
  );
};
