import { Canteen, Dish } from '../types';

export const INITIAL_CANTEENS: Canteen[] = [
  {
    id: 'resto-upgc-1',
    name: 'Resto U 1 - Campus Principal (UPGC)',
    campus: 'Université Peleforo Gon Coulibaly',
    city: 'Korhogo',
    status: 'ouvert',
    crowdLevel: 'faible',
    waitingTimeMinutes: 0,
    openingHoursDejeuner: '11h30 - 14h30',
    openingHoursDiner: '18h30 - 21h00',
    address: 'Campus UPGC, Route de Dikodougou, Korhogo',
    lat: 9.4265865,
    lng: -5.628873,
    placeId: 'ChIJWXNyhYXJtQ8Rq90w86rC5lA'
  },
  {
    id: 'resto-upgc-2',
    name: 'Resto U 2 - Cité Universitaire (CROUK)',
    campus: 'CROU Korhogo',
    city: 'Korhogo',
    status: 'ouvert',
    crowdLevel: 'faible',
    waitingTimeMinutes: 0,
    openingHoursDejeuner: '11h30 - 14h30',
    openingHoursDiner: '18h30 - 21h00',
    address: 'Face aux Résidences Universitaires CROUK, Korhogo',
    lat: 9.4290636,
    lng: -5.6348941,
    placeId: 'ChIJg0JvrNjJtQ8RywEDvvd7WOw'
  },
  {
    id: 'resto-cocody-1',
    name: 'Resto U 1 - Campus Cocody (FHB)',
    campus: 'Université Félix Houphouët-Boigny',
    city: 'Abidjan',
    status: 'ouvert',
    crowdLevel: 'faible',
    waitingTimeMinutes: 0,
    openingHoursDejeuner: '11h30 - 14h30',
    openingHoursDiner: '18h30 - 21h00',
    address: 'Près du Hall 1 & Amphi Montesquieu, Cocody',
    lat: 5.3456163,
    lng: -3.9862555,
    placeId: 'ChIJ70OV94HswQ8RLEA3OjMOlR0'
  },
  {
    id: 'resto-cocody-2',
    name: 'Resto U 2 - Bâtiment Central (FHB)',
    campus: 'Université Félix Houphouët-Boigny',
    city: 'Abidjan',
    status: 'ouvert',
    crowdLevel: 'faible',
    waitingTimeMinutes: 0,
    openingHoursDejeuner: '11h30 - 14h30',
    openingHoursDiner: '18h30 - 21h00',
    address: 'Face à la Grande Bibliothèque Universitaire',
    lat: 5.3445951,
    lng: -3.9857566,
    placeId: 'ChIJmREziIHswQ8Rm3f9wU2X0R4'
  },
  {
    id: 'resto-abobo-adjame',
    name: 'Resto U Abobo-Adjamé (UNA)',
    campus: 'Université Nangui Abrogoua',
    city: 'Abidjan',
    status: 'ouvert',
    crowdLevel: 'faible',
    waitingTimeMinutes: 0,
    openingHoursDejeuner: '11h30 - 14h30',
    openingHoursDiner: '18h30 - 20h30',
    address: 'Entrée principale campus UNA, Abobo',
    lat: 5.3892554,
    lng: -4.0191043,
    placeId: 'ChIJiSKuJdCUwQ8RHO2FWk9VqgI'
  }
];

// Aucun plat par défaut : c'est uniquement l'administration qui publie les plats
export const INITIAL_DISHES: Dish[] = [];
