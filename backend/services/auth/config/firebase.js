import { cert, initializeApp } from "firebase-admin";
import fs from "fs";

const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT
  ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)
  : JSON.parse(fs.readFileSync(new URL("../serviceAccountKey.json", import.meta.url), "utf8"));

export const app = initializeApp({
  credential: cert(serviceAccount),
});