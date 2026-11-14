import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  sendEmailVerification,
  sendPasswordResetEmail,
  onAuthStateChanged,
  updateProfile,
  User,
} from 'firebase/auth';
import {
  doc,
  setDoc,
  getDoc,
  collection,
  query,
  where,
  limit,
  getDocs,
} from 'firebase/firestore';
import { auth, db } from './firebase';

export async function inscrire(
  email: string,
  password: string,
  p: { matricule: string; displayName: string }
) {
  const cleanEmail = email.trim().toLowerCase();
  const cleanMatricule = p.matricule.trim().toUpperCase();
  const cleanName = p.displayName.trim();

  const { user } = await createUserWithEmailAndPassword(auth, cleanEmail, password);
  if (cleanName) {
    await updateProfile(user, { displayName: cleanName }).catch(() => {});
  }

  const safeId = cleanMatricule.replace(/[^a-zA-Z0-9_-]/g, '_');
  await setDoc(
    doc(db, 'students', safeId),
    {
      uid: cleanMatricule,
      firebaseUid: user.uid,
      email: cleanEmail,
      matricule: cleanMatricule,
      displayName: cleanName,
      role: 'student',
      balance: 0,
      savedTickets: [],
      isBlocked: false,
      authProvider: 'firebase_email',
      createdAt: new Date().toISOString(),
    },
    { merge: true }
  );

  await sendEmailVerification(user);
  return user;
}

export const connecter = (email: string, password: string) =>
  signInWithEmailAndPassword(auth, email.trim().toLowerCase(), password);

export const motDePasseOublie = (email: string) =>
  sendPasswordResetEmail(auth, email.trim().toLowerCase());

export const deconnecter = () => signOut(auth);

export const observerEtatAuth = (callback: (user: User | null) => void) =>
  onAuthStateChanged(auth, callback);

export async function lireProfil(uid: string) {
  const q = query(
    collection(db, 'students'),
    where('firebaseUid', '==', uid),
    limit(1)
  );
  const qSnap = await getDocs(q);
  if (!qSnap.empty) {
    return qSnap.docs[0].data();
  }
  const directSnap = await getDoc(doc(db, 'students', uid));
  return directSnap.exists() ? directSnap.data() : null;
}
