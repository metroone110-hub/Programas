export type MealType = 'dejeuner' | 'diner';

export type CrowdLevel = 'faible' | 'moyen' | 'eleve';

export interface Canteen {
  id: string;
  name: string;
  campus: string;
  city: string;
  status: 'ouvert' | 'ferme' | 'bientot_ouvert';
  crowdLevel: CrowdLevel;
  waitingTimeMinutes: number;
  openingHoursDejeuner: string;
  openingHoursDiner: string;
  address: string;
  lat: number;
  lng: number;
  placeId?: string;
}

export interface Dish {
  id: string;
  name: string;
  description: string;
  category: 'plat_principal' | 'entree' | 'dessert' | 'boisson';
  price: number; // in FCFA (e.g. 200 FCFA)
  regularPrice?: number; // non-subsidized (e.g. 1500 FCFA)
  imageUrl: string;
  isAvailable: boolean;
  mealType: MealType;
  canteenId: string;
  calories?: number;
  tags: string[];
  allergens?: string[];
  rating?: number;
  ratingCount?: number;
}

export interface MealTicket {
  id: string;
  ticketNumber: string;
  studentId: string;
  studentName: string;
  studentMatricule: string;
  canteenId: string;
  canteenName: string;
  dishName: string;
  mealType: MealType;
  date: string;
  price: number;
  status: 'valid' | 'used' | 'cancelled';
  qrCodeData: string;
  purchaseTime: string;
  usedTime?: string;
  usedAtIso?: string;
  purchaseIso?: string;
  paymentMethod?: string;
  paymentClaimId?: string;
  transferredFrom?: string;
  transferredFromPhoto?: string;
  transferredTo?: string;
  transferredAt?: string;
}

export interface PaymentReceiptItem {
  dishName: string;
  quantity: number;
  unitPriceFcfa: number;
}

export interface PaymentReceipt {
  id: string;
  reference: string;
  paymentId: string;
  studentName: string;
  studentMatricule: string;
  amountFcfa: number;
  baseAmountFcfa: number;
  feesAmountFcfa: number;
  ticketCount: number;
  paymentMethod: string;
  canteenName: string;
  items: PaymentReceiptItem[];
  ticketNumbers: string[];
  createdAtIso: string;
  displayDate: string;
  displayTime: string;
  status: 'paid';
}

export interface MonthlySpendingSummary {
  monthKey: string;
  monthLabel: string;
  totalSpentFcfa: number;
  ticketsBoughtCount: number;
  mealsTakenCount: number;
  subsidiesSavedFcfa: number;
  ordersCount: number;
}

export interface DishRatingSummary {
  dishKey: string;
  dishId?: string;
  dishName: string;
  upCount: number;
  downCount: number;
  totalVotes: number;
  satisfactionPercent: number;
}

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string;
  matricule?: string;
  phone?: string;
  university?: string;
  campus?: string;
  nfcTagId?: string;
  nfcUpdatedAt?: string;
  nfcP2pEnabled?: boolean;
  nfcP2pUpdatedAt?: string;
  role: 'student' | 'admin' | 'staff';
  balance: number; // In FCFA
  savedTickets: MealTicket[];
  createdAt?: string;
  lastPasswordReset?: string;
  isBlocked?: boolean;
  blockedReason?: string;
  blockedAt?: string;
  pinSalt?: string;
  pinHash?: string;
  pinFails?: number;
  ticketCounts?: {
    valid: number;
    used: number;
    total: number;
  };
}

export interface Transaction {
  id: string;
  userId: string;
  type: 'recharge' | 'ticket_purchase' | 'refund';
  amount: number;
  paymentMethod: 'Wave' | 'Orange Money' | 'MTN MoMo' | 'Moov Money' | 'Solde CROU';
  date: string;
  status: 'success' | 'pending' | 'failed';
  reference: string;
}

export type MysterySeasonStatus = 'active' | 'revealed' | 'archived';

export interface MysteryRevealedCard {
  slotIndex: number; // 0, 1, or 2
  dishName: string;
  votes: number;
  percent: number;
}

export interface MysterySeason {
  id: string;
  seasonLabel: string;
  mealType: MealType;
  status: MysterySeasonStatus;
  cardCount: number;
  revealedCards: MysteryRevealedCard[];
  winningDishName?: string;
  totalVotes?: number;
  createdAt: string;
  revealedAt?: string;
}

export interface MysterySeasonVault {
  seasonId: string;
  shuffledDishes: [string, string, string];
  originalInputs?: [string, string, string];
  mealType: MealType;
  createdAt: string;
}

export interface MysterySeasonVote {
  seasonId: string;
  voterUid: string;
  studentMatricule?: string;
  slotIndex: number;
  createdAt: string;
}

export interface MysterySlotStat {
  slotIndex: number;
  dishName: string;
  votes: number;
  percent: number;
}

export interface MysterySeasonAdminStats {
  seasonId: string;
  totalVotes: number;
  slots: MysterySlotStat[];
  leadingDishName: string | null;
}

