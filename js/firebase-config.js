import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import { getAnalytics, isSupported } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-analytics.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";

// Your web app's Firebase configuration
export const firebaseConfig = {
  apiKey: "AIzaSyAQcTgX_XPFE2DXyUdTNL0NYupqAXmhFII",
  authDomain: "mercurymarketingmedia-123.firebaseapp.com",
  projectId: "mercurymarketingmedia-123",
  storageBucket: "mercurymarketingmedia-123.firebasestorage.app",
  messagingSenderId: "453197277864",
  appId: "1:453197277864:web:783f35d123e2006fbbf09d",
  measurementId: "G-E64GFW1Y3B"
};

// Initialize Firebase
export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);

// Initialize Analytics safely (only in supported browser environments)
export let analytics = null;
isSupported().then((supported) => {
  if (supported) {
    analytics = getAnalytics(app);
  }
}).catch(() => {});

// Default Cloudinary settings (API secret is never stored in client-side code)
export const CLOUDINARY_DEFAULT = {
  cloudName: "wvhajo3x",
  uploadPreset: "ml_default",
  apiKey: "672165278574842"
};
