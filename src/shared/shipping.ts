export type ShippingZoneId =
  | 'pickup'
  | 'davao_city'
  | 'davao_region'
  | 'mindanao'
  | 'visayas'
  | 'ncr_luzon';

export interface ShippingQuote {
  zoneId: ShippingZoneId;
  zoneLabel: string;
  courierName: string;
  etaText: string;
  distanceKm: number;
  matchedLocationLabel: string;
  isEstimated: boolean;
  freeShippingApplied: boolean;
  originalFeeCentavos: number;
  shippingFeeCentavos: number;
}

export interface ShippingConfigInput {
  mode?: string;
  baseFeeCentavos?: number;
  flatFeeCentavos?: number;
  freeThresholdCentavos?: number;
}

interface GeoPoint {
  lat: number;
  lng: number;
  zone: Exclude<ShippingZoneId, 'pickup'>;
  label: string;
  roadFactor?: number;
}

// Origin: DAVAO TECH BARGAIN Store Hub (D. Suazo St., Poblacion District, Davao City)
export const STORE_ORIGIN = {
  name: 'DAVAO TECH BARGAIN Hub',
  addressLabel: 'D. Suazo St., Brgy. 28-C, Poblacion District, Davao City',
  mapsUrl: 'https://maps.app.goo.gl/bhTvj13Rauw4yZA49',
  city: 'Davao City',
  province: 'Davao del Sur',
  lat: 7.0712293,
  lng: 125.6187042,
};

const DAVAO_DISTRICTS: Record<string, GeoPoint> = {
  poblacion: { lat: 7.0644, lng: 125.6078, zone: 'davao_city', label: 'Poblacion, Davao City', roadFactor: 1.2 },
  roxas: { lat: 7.0706, lng: 125.6138, zone: 'davao_city', label: 'Roxas Ave, Davao City', roadFactor: 1.2 },
  bajada: { lat: 7.0888, lng: 125.6123, zone: 'davao_city', label: 'Bajada, Davao City', roadFactor: 1.2 },
  obrero: { lat: 7.0853, lng: 125.6152, zone: 'davao_city', label: 'Obrero, Davao City', roadFactor: 1.2 },
  agdao: { lat: 7.0815, lng: 125.6272, zone: 'davao_city', label: 'Agdao, Davao City', roadFactor: 1.2 },
  lanang: { lat: 7.1052, lng: 125.6435, zone: 'davao_city', label: 'Lanang, Davao City', roadFactor: 1.2 },
  sasa: { lat: 7.1255, lng: 125.6548, zone: 'davao_city', label: 'Sasa, Davao City', roadFactor: 1.2 },
  panacan: { lat: 7.1575, lng: 125.6612, zone: 'davao_city', label: 'Panacan, Davao City', roadFactor: 1.2 },
  tibungco: { lat: 7.1947, lng: 125.6512, zone: 'davao_city', label: 'Tibungco, Davao City', roadFactor: 1.2 },
  bunawan: { lat: 7.2323, lng: 125.6435, zone: 'davao_city', label: 'Bunawan, Davao City', roadFactor: 1.2 },
  lasang: { lat: 7.2692, lng: 125.6525, zone: 'davao_city', label: 'Lasang, Davao City', roadFactor: 1.2 },
  buhangin: { lat: 7.1144, lng: 125.6164, zone: 'davao_city', label: 'Buhangin, Davao City', roadFactor: 1.2 },
  cabantian: { lat: 7.1332, lng: 125.6182, zone: 'davao_city', label: 'Cabantian, Davao City', roadFactor: 1.2 },
  indangan: { lat: 7.1525, lng: 125.5965, zone: 'davao_city', label: 'Indangan, Davao City', roadFactor: 1.2 },
  matina: { lat: 7.0566, lng: 125.5818, zone: 'davao_city', label: 'Matina, Davao City', roadFactor: 1.2 },
  ecoland: { lat: 7.0512, lng: 125.5988, zone: 'davao_city', label: 'Ecoland, Davao City', roadFactor: 1.2 },
  maa: { lat: 7.0785, lng: 125.5742, zone: 'davao_city', label: 'Maa, Davao City', roadFactor: 1.2 },
  bangkal: { lat: 7.0562, lng: 125.5572, zone: 'davao_city', label: 'Bangkal, Davao City', roadFactor: 1.2 },
  talomo: { lat: 7.0488, lng: 125.5458, zone: 'davao_city', label: 'Talomo, Davao City', roadFactor: 1.2 },
  catalunan: { lat: 7.0748, lng: 125.5342, zone: 'davao_city', label: 'Catalunan, Davao City', roadFactor: 1.2 },
  toril: { lat: 7.0185, lng: 125.4972, zone: 'davao_city', label: 'Toril, Davao City', roadFactor: 1.2 },
  mintal: { lat: 7.0894, lng: 125.4998, zone: 'davao_city', label: 'Mintal, Davao City', roadFactor: 1.2 },
  tugbok: { lat: 7.1015, lng: 125.5055, zone: 'davao_city', label: 'Tugbok, Davao City', roadFactor: 1.2 },
  calinan: { lat: 7.1886, lng: 125.4518, zone: 'davao_city', label: 'Calinan, Davao City', roadFactor: 1.2 },
};

interface KnownLandmark {
  keywords: string[];
  label: string;
  lat: number;
  lng: number;
}

const DAVAO_LANDMARKS: KnownLandmark[] = [
  { keywords: ['sm city davao', 'sm ecoland', 'ecoland terminal', 'quiboloy'], label: 'SM City Davao (Ecoland)', lat: 7.0493, lng: 125.5877 },
  { keywords: ['abreeza', 'ayala malls abreeza'], label: 'Abreeza Mall (Bajada)', lat: 7.0912, lng: 125.6111 },
  { keywords: ['sm lanang', 'lanang premier'], label: 'SM Lanang Premier', lat: 7.0989, lng: 125.6307 },
  { keywords: ['gaisano mall', 'gmall bajada', 'gaisano bajada', 'gmall of davao'], label: 'Gaisano Mall of Davao (Bajada)', lat: 7.0781, lng: 125.6137 },
  { keywords: ['victoria plaza', 'nccc victoria'], label: 'NCCC Victoria Plaza (Bajada)', lat: 7.0846, lng: 125.6125 },
  { keywords: ['nccc buhangin', 'buhangin gym', 'milan buhangin'], label: 'NCCC Mall Buhangin', lat: 7.1149, lng: 125.6186 },
  { keywords: ['ateneo', 'addu', 'jacinto', 'claveria'], label: 'Ateneo de Davao / Jacinto Area', lat: 7.0715, lng: 125.6129 },
  { keywords: ['um matina', 'university of mindanao'], label: 'University of Mindanao (Matina)', lat: 7.0642, lng: 125.5956 },
  { keywords: ['city hall', 'san pedro', 'rizal park'], label: 'Davao City Hall / San Pedro Square', lat: 7.0645, lng: 125.6081 },
  { keywords: ['peoples park', 'people s park', 'palma gil'], label: "People's Park (Palma Gil St.)", lat: 7.0695, lng: 125.6095 },
  { keywords: ['roxas night market', 'aldevinco'], label: 'Roxas Night Market / Aldevinco', lat: 7.0706, lng: 125.6136 },
  { keywords: ['spmc', 'southern philippines medical'], label: 'Southern Philippines Medical Center (SPMC)', lat: 7.0956, lng: 125.6199 },
  { keywords: ['davao doctors', 'quirino'], label: 'Davao Doctors Hospital (Quirino)', lat: 7.0686, lng: 125.6012 },
  { keywords: ['matina town square', 'mts', 'matina crossing'], label: 'Matina Town Square / Matina Crossing', lat: 7.0604, lng: 125.5931 },
  { keywords: ['matina pangi', 'matina aplaya'], label: 'Matina Pangi / Aplaya Junction', lat: 7.0545, lng: 125.5762 },
  { keywords: ['gaisano toril', 'toril poblacion', 'rasay toril'], label: 'Gaisano Grand Mall Toril', lat: 7.0185, lng: 125.4972 },
  { keywords: ['up mindanao', 'mintal market'], label: 'UP Mindanao / Mintal Poblacion', lat: 7.0872, lng: 125.4956 },
  { keywords: ['davao airport', 'bangoy airport', 'francisco bangoy'], label: 'Davao International Airport (Sasa)', lat: 7.1255, lng: 125.6458 },
  { keywords: ['sasa wharf', 'samal ferry'], label: 'Sasa Wharf / Ferry Terminal', lat: 7.1319, lng: 125.6619 },
  { keywords: ['citimall maa', 'nccc maa', 'snr davao', 's r davao', 'macarthur highway maa'], label: 'S&R / NCCC Maa Junction', lat: 7.0698, lng: 125.5918 },
  { keywords: ['felcris', 'centrale'], label: 'Felcris Centrale (Quimpo Blvd.)', lat: 7.0573, lng: 125.6033 },
  { keywords: ['azuela cove'], label: 'Azuela Cove (Lanang)', lat: 7.1072, lng: 125.6468 },
  { keywords: ['gaisano grand tibungco', 'tibungco'], label: 'Tibungco Public Market / Crossing', lat: 7.1947, lng: 125.6512 },
  { keywords: ['gaisano grand panabo', 'panabo'], label: 'Panabo City Public Market / Highway', lat: 7.3081, lng: 125.6836 },
  { keywords: ['gaisano tagum', 'tagum city hall', 'new city hall tagum'], label: 'Tagum City Center / Gaisano Mall', lat: 7.4479, lng: 125.8078 },
  { keywords: ['gaisano digos', 'digos'], label: 'Digos City Center', lat: 6.7496, lng: 125.3572 },
];

const PH_CITIES: Record<string, GeoPoint> = {
  'davao city': { lat: 7.0712293, lng: 125.6187042, zone: 'davao_city', label: 'Davao City', roadFactor: 1.15 },
  davao: { lat: 7.0712293, lng: 125.6187042, zone: 'davao_city', label: 'Davao City', roadFactor: 1.15 },
  // Davao Region
  samal: { lat: 7.0752, lng: 125.7089, zone: 'davao_region', label: 'Island Garden City of Samal', roadFactor: 1.35 },
  igacos: { lat: 7.0752, lng: 125.7089, zone: 'davao_region', label: 'Island Garden City of Samal', roadFactor: 1.35 },
  panabo: { lat: 7.3081, lng: 125.6836, zone: 'davao_region', label: 'Panabo City, Davao del Norte', roadFactor: 1.22 },
  carmen: { lat: 7.3622, lng: 125.7072, zone: 'davao_region', label: 'Carmen, Davao del Norte', roadFactor: 1.22 },
  tagum: { lat: 7.4479, lng: 125.8078, zone: 'davao_region', label: 'Tagum City, Davao del Norte', roadFactor: 1.22 },
  'santo tomas': { lat: 7.5285, lng: 125.6221, zone: 'davao_region', label: 'Santo Tomas, Davao del Norte', roadFactor: 1.25 },
  'sto tomas': { lat: 7.5285, lng: 125.6221, zone: 'davao_region', label: 'Santo Tomas, Davao del Norte', roadFactor: 1.25 },
  kapalong: { lat: 7.5858, lng: 125.7048, zone: 'davao_region', label: 'Kapalong, Davao del Norte', roadFactor: 1.25 },
  'sta cruz': { lat: 6.8351, lng: 125.4143, zone: 'davao_region', label: 'Santa Cruz, Davao del Sur', roadFactor: 1.22 },
  'santa cruz': { lat: 6.8351, lng: 125.4143, zone: 'davao_region', label: 'Santa Cruz, Davao del Sur', roadFactor: 1.22 },
  digos: { lat: 6.7496, lng: 125.3572, zone: 'davao_region', label: 'Digos City, Davao del Sur', roadFactor: 1.22 },
  bansalan: { lat: 6.7861, lng: 125.2145, zone: 'davao_region', label: 'Bansalan, Davao del Sur', roadFactor: 1.25 },
  hagonoy: { lat: 6.6889, lng: 125.3239, zone: 'davao_region', label: 'Hagonoy, Davao del Sur', roadFactor: 1.25 },
  padada: { lat: 6.6442, lng: 125.3442, zone: 'davao_region', label: 'Padada, Davao del Sur', roadFactor: 1.25 },
  sulop: { lat: 6.6012, lng: 125.3458, zone: 'davao_region', label: 'Sulop, Davao del Sur', roadFactor: 1.25 },
  malita: { lat: 6.4083, lng: 125.6164, zone: 'davao_region', label: 'Malita, Davao Occidental', roadFactor: 1.3 },
  maco: { lat: 7.3592, lng: 125.8555, zone: 'davao_region', label: 'Maco, Davao de Oro', roadFactor: 1.25 },
  nabunturan: { lat: 7.6054, lng: 125.9669, zone: 'davao_region', label: 'Nabunturan, Davao de Oro', roadFactor: 1.25 },
  monkayo: { lat: 7.8195, lng: 126.0531, zone: 'davao_region', label: 'Monkayo, Davao de Oro', roadFactor: 1.25 },
  pantukan: { lat: 7.1322, lng: 125.8975, zone: 'davao_region', label: 'Pantukan, Davao de Oro', roadFactor: 1.28 },
  mati: { lat: 6.9551, lng: 126.2166, zone: 'davao_region', label: 'Mati City, Davao Oriental', roadFactor: 1.35 },
  lupon: { lat: 6.8981, lng: 126.0112, zone: 'davao_region', label: 'Lupon, Davao Oriental', roadFactor: 1.32 },
  banaybanay: { lat: 6.9682, lng: 126.0118, zone: 'davao_region', label: 'Banaybanay, Davao Oriental', roadFactor: 1.32 },
  // Wider Mindanao
  'general santos': { lat: 6.1164, lng: 125.1716, zone: 'mindanao', label: 'General Santos City', roadFactor: 1.25 },
  gensan: { lat: 6.1164, lng: 125.1716, zone: 'mindanao', label: 'General Santos City', roadFactor: 1.25 },
  polomolok: { lat: 6.2211, lng: 125.0631, zone: 'mindanao', label: 'Polomolok, South Cotabato', roadFactor: 1.25 },
  koronadal: { lat: 6.5031, lng: 124.8469, zone: 'mindanao', label: 'Koronadal City, South Cotabato', roadFactor: 1.28 },
  marbel: { lat: 6.5031, lng: 124.8469, zone: 'mindanao', label: 'Koronadal City, South Cotabato', roadFactor: 1.28 },
  tacurong: { lat: 6.6928, lng: 124.6764, zone: 'mindanao', label: 'Tacurong City, Sultan Kudarat', roadFactor: 1.28 },
  isulan: { lat: 6.6295, lng: 124.6056, zone: 'mindanao', label: 'Isulan, Sultan Kudarat', roadFactor: 1.28 },
  kidapawan: { lat: 7.0083, lng: 125.0894, zone: 'mindanao', label: 'Kidapawan City, Cotabato', roadFactor: 1.28 },
  kabacan: { lat: 7.1061, lng: 124.8286, zone: 'mindanao', label: 'Kabacan, Cotabato', roadFactor: 1.28 },
  midsayap: { lat: 7.1903, lng: 124.5331, zone: 'mindanao', label: 'Midsayap, Cotabato', roadFactor: 1.28 },
  'cotabato city': { lat: 7.2236, lng: 124.2464, zone: 'mindanao', label: 'Cotabato City', roadFactor: 1.3 },
  cotabato: { lat: 7.2236, lng: 124.2464, zone: 'mindanao', label: 'Cotabato City', roadFactor: 1.3 },
  'cagayan de oro': { lat: 8.4542, lng: 124.6319, zone: 'mindanao', label: 'Cagayan de Oro City', roadFactor: 1.35 },
  cdo: { lat: 8.4542, lng: 124.6319, zone: 'mindanao', label: 'Cagayan de Oro City', roadFactor: 1.35 },
  malaybalay: { lat: 8.1575, lng: 125.1278, zone: 'mindanao', label: 'Malaybalay City, Bukidnon', roadFactor: 1.35 },
  valencia: { lat: 7.9064, lng: 125.0942, zone: 'mindanao', label: 'Valencia City, Bukidnon', roadFactor: 1.35 },
  iligan: { lat: 8.228, lng: 124.2452, zone: 'mindanao', label: 'Iligan City', roadFactor: 1.35 },
  marawi: { lat: 7.9986, lng: 124.2928, zone: 'mindanao', label: 'Marawi City', roadFactor: 1.35 },
  butuan: { lat: 8.9475, lng: 125.5406, zone: 'mindanao', label: 'Butuan City', roadFactor: 1.28 },
  cabadbaran: { lat: 9.1233, lng: 125.5347, zone: 'mindanao', label: 'Cabadbaran City, Agusan del Norte', roadFactor: 1.28 },
  bayugan: { lat: 8.7167, lng: 125.75, zone: 'mindanao', label: 'Bayugan City, Agusan del Sur', roadFactor: 1.25 },
  'san francisco': { lat: 8.5042, lng: 125.9781, zone: 'mindanao', label: 'San Francisco, Agusan del Sur', roadFactor: 1.25 },
  bislig: { lat: 8.2117, lng: 126.3208, zone: 'mindanao', label: 'Bislig City, Surigao del Sur', roadFactor: 1.32 },
  tandag: { lat: 9.0781, lng: 126.1972, zone: 'mindanao', label: 'Tandag City, Surigao del Sur', roadFactor: 1.32 },
  surigao: { lat: 9.789, lng: 125.495, zone: 'mindanao', label: 'Surigao City', roadFactor: 1.3 },
  ozamiz: { lat: 8.1481, lng: 123.8406, zone: 'mindanao', label: 'Ozamiz City', roadFactor: 1.35 },
  oroquieta: { lat: 8.4858, lng: 123.8047, zone: 'mindanao', label: 'Oroquieta City', roadFactor: 1.35 },
  pagadian: { lat: 7.8257, lng: 123.437, zone: 'mindanao', label: 'Pagadian City', roadFactor: 1.35 },
  dipolog: { lat: 8.5872, lng: 123.3408, zone: 'mindanao', label: 'Dipolog City', roadFactor: 1.35 },
  zamboanga: { lat: 6.9214, lng: 122.079, zone: 'mindanao', label: 'Zamboanga City', roadFactor: 1.32 },
  // Visayas
  cebu: { lat: 10.3157, lng: 123.8854, zone: 'visayas', label: 'Cebu City', roadFactor: 1.05 },
  'cebu city': { lat: 10.3157, lng: 123.8854, zone: 'visayas', label: 'Cebu City', roadFactor: 1.05 },
  mandaue: { lat: 10.3236, lng: 123.9223, zone: 'visayas', label: 'Mandaue City, Cebu', roadFactor: 1.05 },
  'lapu lapu': { lat: 10.3103, lng: 123.9494, zone: 'visayas', label: 'Lapu-Lapu City, Cebu', roadFactor: 1.05 },
  talisay: { lat: 10.2447, lng: 123.8494, zone: 'visayas', label: 'Talisay City, Cebu', roadFactor: 1.05 },
  toledo: { lat: 10.3772, lng: 123.6386, zone: 'visayas', label: 'Toledo City, Cebu', roadFactor: 1.05 },
  tagbilaran: { lat: 9.6475, lng: 123.8533, zone: 'visayas', label: 'Tagbilaran City, Bohol', roadFactor: 1.05 },
  dumaguete: { lat: 9.3068, lng: 123.3054, zone: 'visayas', label: 'Dumaguete City', roadFactor: 1.05 },
  iloilo: { lat: 10.7202, lng: 122.5621, zone: 'visayas', label: 'Iloilo City', roadFactor: 1.05 },
  bacolod: { lat: 10.6765, lng: 122.9509, zone: 'visayas', label: 'Bacolod City', roadFactor: 1.05 },
  roxas: { lat: 11.5853, lng: 122.7511, zone: 'visayas', label: 'Roxas City, Capiz', roadFactor: 1.05 },
  kalibo: { lat: 11.7061, lng: 122.3649, zone: 'visayas', label: 'Kalibo, Aklan', roadFactor: 1.05 },
  tacloban: { lat: 11.2543, lng: 125.0048, zone: 'visayas', label: 'Tacloban City', roadFactor: 1.05 },
  ormoc: { lat: 11.005, lng: 124.6075, zone: 'visayas', label: 'Ormoc City', roadFactor: 1.05 },
  catbalogan: { lat: 11.7753, lng: 124.8861, zone: 'visayas', label: 'Catbalogan City, Samar', roadFactor: 1.05 },
  // Metro Manila & Luzon
  manila: { lat: 14.5995, lng: 120.9842, zone: 'ncr_luzon', label: 'City of Manila, Metro Manila', roadFactor: 1.02 },
  'quezon city': { lat: 14.676, lng: 121.0437, zone: 'ncr_luzon', label: 'Quezon City, Metro Manila', roadFactor: 1.02 },
  makati: { lat: 14.5547, lng: 121.0244, zone: 'ncr_luzon', label: 'Makati City, Metro Manila', roadFactor: 1.02 },
  taguig: { lat: 14.5176, lng: 121.0509, zone: 'ncr_luzon', label: 'Taguig City, Metro Manila', roadFactor: 1.02 },
  pasig: { lat: 14.5764, lng: 121.0851, zone: 'ncr_luzon', label: 'Pasig City, Metro Manila', roadFactor: 1.02 },
  mandaluyong: { lat: 14.5794, lng: 121.0359, zone: 'ncr_luzon', label: 'Mandaluyong City, Metro Manila', roadFactor: 1.02 },
  pasay: { lat: 14.5378, lng: 121.0014, zone: 'ncr_luzon', label: 'Pasay City, Metro Manila', roadFactor: 1.02 },
  paranaque: { lat: 14.4793, lng: 121.0198, zone: 'ncr_luzon', label: 'Parañaque City, Metro Manila', roadFactor: 1.02 },
  'las pinas': { lat: 14.4445, lng: 120.9939, zone: 'ncr_luzon', label: 'Las Piñas City, Metro Manila', roadFactor: 1.02 },
  muntinlupa: { lat: 14.4081, lng: 121.0415, zone: 'ncr_luzon', label: 'Muntinlupa City, Metro Manila', roadFactor: 1.02 },
  caloocan: { lat: 14.6577, lng: 120.9842, zone: 'ncr_luzon', label: 'Caloocan City, Metro Manila', roadFactor: 1.02 },
  marikina: { lat: 14.6507, lng: 121.1029, zone: 'ncr_luzon', label: 'Marikina City, Metro Manila', roadFactor: 1.02 },
  valenzuela: { lat: 14.7011, lng: 120.983, zone: 'ncr_luzon', label: 'Valenzuela City, Metro Manila', roadFactor: 1.02 },
  malabon: { lat: 14.6681, lng: 120.9658, zone: 'ncr_luzon', label: 'Malabon City, Metro Manila', roadFactor: 1.02 },
  navotas: { lat: 14.6667, lng: 120.9417, zone: 'ncr_luzon', label: 'Navotas City, Metro Manila', roadFactor: 1.02 },
  'san juan': { lat: 14.6019, lng: 121.0355, zone: 'ncr_luzon', label: 'San Juan City, Metro Manila', roadFactor: 1.02 },
  antipolo: { lat: 14.5863, lng: 121.1753, zone: 'ncr_luzon', label: 'Antipolo City, Rizal', roadFactor: 1.04 },
  bacoor: { lat: 14.459, lng: 120.9371, zone: 'ncr_luzon', label: 'Bacoor City, Cavite', roadFactor: 1.04 },
  imus: { lat: 14.4297, lng: 120.9367, zone: 'ncr_luzon', label: 'Imus City, Cavite', roadFactor: 1.04 },
  dasmarinas: { lat: 14.3294, lng: 120.9367, zone: 'ncr_luzon', label: 'Dasmariñas City, Cavite', roadFactor: 1.04 },
  tagaytay: { lat: 14.1153, lng: 120.9621, zone: 'ncr_luzon', label: 'Tagaytay City, Cavite', roadFactor: 1.04 },
  'santa rosa': { lat: 14.3122, lng: 121.1114, zone: 'ncr_luzon', label: 'Santa Rosa, Laguna', roadFactor: 1.04 },
  calamba: { lat: 14.2117, lng: 121.1653, zone: 'ncr_luzon', label: 'Calamba City, Laguna', roadFactor: 1.04 },
  binan: { lat: 14.3422, lng: 121.0806, zone: 'ncr_luzon', label: 'Biñan City, Laguna', roadFactor: 1.04 },
  lipa: { lat: 13.9411, lng: 121.1631, zone: 'ncr_luzon', label: 'Lipa City, Batangas', roadFactor: 1.05 },
  batangas: { lat: 13.7565, lng: 121.0583, zone: 'ncr_luzon', label: 'Batangas City', roadFactor: 1.05 },
  lucena: { lat: 13.9414, lng: 121.6234, zone: 'ncr_luzon', label: 'Lucena City, Quezon', roadFactor: 1.05 },
  malolos: { lat: 14.8433, lng: 120.8114, zone: 'ncr_luzon', label: 'Malolos City, Bulacan', roadFactor: 1.04 },
  meycauayan: { lat: 14.7369, lng: 120.9608, zone: 'ncr_luzon', label: 'Meycauayan, Bulacan', roadFactor: 1.04 },
  'san fernando': { lat: 15.0286, lng: 120.6898, zone: 'ncr_luzon', label: 'San Fernando, Pampanga', roadFactor: 1.05 },
  angeles: { lat: 15.145, lng: 120.5887, zone: 'ncr_luzon', label: 'Angeles City, Pampanga', roadFactor: 1.05 },
  tarlac: { lat: 15.4802, lng: 120.5979, zone: 'ncr_luzon', label: 'Tarlac City', roadFactor: 1.05 },
  cabanatuan: { lat: 15.4865, lng: 120.9665, zone: 'ncr_luzon', label: 'Cabanatuan City, Nueva Ecija', roadFactor: 1.05 },
  olongapo: { lat: 14.8386, lng: 120.2842, zone: 'ncr_luzon', label: 'Olongapo City', roadFactor: 1.05 },
  dagupan: { lat: 16.0433, lng: 120.3333, zone: 'ncr_luzon', label: 'Dagupan City, Pangasinan', roadFactor: 1.06 },
  baguio: { lat: 16.4023, lng: 120.596, zone: 'ncr_luzon', label: 'Baguio City, Benguet', roadFactor: 1.06 },
  vigan: { lat: 17.5747, lng: 120.3869, zone: 'ncr_luzon', label: 'Vigan City, Ilocos Sur', roadFactor: 1.06 },
  laoag: { lat: 18.1987, lng: 120.5936, zone: 'ncr_luzon', label: 'Laoag City, Ilocos Norte', roadFactor: 1.06 },
  tuguegarao: { lat: 17.6132, lng: 121.727, zone: 'ncr_luzon', label: 'Tuguegarao City, Cagayan', roadFactor: 1.06 },
  naga: { lat: 13.6218, lng: 123.1948, zone: 'ncr_luzon', label: 'Naga City, Camarines Sur', roadFactor: 1.05 },
  legazpi: { lat: 13.1391, lng: 123.7438, zone: 'ncr_luzon', label: 'Legazpi City, Albay', roadFactor: 1.05 },
  'puerto princesa': { lat: 9.7392, lng: 118.7353, zone: 'ncr_luzon', label: 'Puerto Princesa, Palawan', roadFactor: 1.05 },
};

const PH_PROVINCES: Record<string, GeoPoint> = {
  'davao del sur': { lat: 6.77, lng: 125.35, zone: 'davao_region', label: 'Davao del Sur', roadFactor: 1.22 },
  'davao del norte': { lat: 7.4479, lng: 125.8078, zone: 'davao_region', label: 'Davao del Norte', roadFactor: 1.22 },
  'davao de oro': { lat: 7.6054, lng: 125.9669, zone: 'davao_region', label: 'Davao de Oro', roadFactor: 1.25 },
  'compostela valley': { lat: 7.6054, lng: 125.9669, zone: 'davao_region', label: 'Davao de Oro', roadFactor: 1.25 },
  'davao oriental': { lat: 6.9551, lng: 126.2166, zone: 'davao_region', label: 'Davao Oriental', roadFactor: 1.35 },
  'davao occidental': { lat: 6.4083, lng: 125.6164, zone: 'davao_region', label: 'Davao Occidental', roadFactor: 1.3 },
  'south cotabato': { lat: 6.38, lng: 124.95, zone: 'mindanao', label: 'South Cotabato', roadFactor: 1.28 },
  sarangani: { lat: 6.08, lng: 125.29, zone: 'mindanao', label: 'Sarangani', roadFactor: 1.28 },
  'sultan kudarat': { lat: 6.57, lng: 124.42, zone: 'mindanao', label: 'Sultan Kudarat', roadFactor: 1.28 },
  cotabato: { lat: 7.12, lng: 124.85, zone: 'mindanao', label: 'Cotabato Province', roadFactor: 1.28 },
  'north cotabato': { lat: 7.12, lng: 124.85, zone: 'mindanao', label: 'Cotabato Province', roadFactor: 1.28 },
  maguindanao: { lat: 7.15, lng: 124.28, zone: 'mindanao', label: 'Maguindanao', roadFactor: 1.3 },
  bukidnon: { lat: 8.05, lng: 125.09, zone: 'mindanao', label: 'Bukidnon', roadFactor: 1.35 },
  'misamis oriental': { lat: 8.5, lng: 124.75, zone: 'mindanao', label: 'Misamis Oriental', roadFactor: 1.35 },
  'misamis occidental': { lat: 8.33, lng: 123.72, zone: 'mindanao', label: 'Misamis Occidental', roadFactor: 1.35 },
  'lanao del norte': { lat: 8.15, lng: 124.1, zone: 'mindanao', label: 'Lanao del Norte', roadFactor: 1.35 },
  'lanao del sur': { lat: 7.9, lng: 124.3, zone: 'mindanao', label: 'Lanao del Sur', roadFactor: 1.35 },
  'agusan del norte': { lat: 8.95, lng: 125.54, zone: 'mindanao', label: 'Agusan del Norte', roadFactor: 1.28 },
  'agusan del sur': { lat: 8.55, lng: 125.88, zone: 'mindanao', label: 'Agusan del Sur', roadFactor: 1.28 },
  'surigao del norte': { lat: 9.75, lng: 125.5, zone: 'mindanao', label: 'Surigao del Norte', roadFactor: 1.3 },
  'surigao del sur': { lat: 8.75, lng: 126.15, zone: 'mindanao', label: 'Surigao del Sur', roadFactor: 1.32 },
  'dinagat islands': { lat: 10.13, lng: 125.6, zone: 'mindanao', label: 'Dinagat Islands', roadFactor: 1.3 },
  camiguin: { lat: 9.17, lng: 124.72, zone: 'mindanao', label: 'Camiguin', roadFactor: 1.25 },
  'zamboanga del sur': { lat: 7.82, lng: 123.38, zone: 'mindanao', label: 'Zamboanga del Sur', roadFactor: 1.35 },
  'zamboanga del norte': { lat: 8.35, lng: 123.15, zone: 'mindanao', label: 'Zamboanga del Norte', roadFactor: 1.35 },
  'zamboanga sibugay': { lat: 7.8, lng: 122.65, zone: 'mindanao', label: 'Zamboanga Sibugay', roadFactor: 1.35 },
  basilan: { lat: 6.6, lng: 122.05, zone: 'mindanao', label: 'Basilan', roadFactor: 1.3 },
  sulu: { lat: 6.0, lng: 121.0, zone: 'mindanao', label: 'Sulu', roadFactor: 1.2 },
  'tawi tawi': { lat: 5.15, lng: 120.1, zone: 'mindanao', label: 'Tawi-Tawi', roadFactor: 1.2 },
  cebu: { lat: 10.3157, lng: 123.8854, zone: 'visayas', label: 'Cebu', roadFactor: 1.05 },
  bohol: { lat: 9.85, lng: 124.14, zone: 'visayas', label: 'Bohol', roadFactor: 1.05 },
  'negros oriental': { lat: 9.55, lng: 123.1, zone: 'visayas', label: 'Negros Oriental', roadFactor: 1.05 },
  'negros occidental': { lat: 10.45, lng: 122.95, zone: 'visayas', label: 'Negros Occidental', roadFactor: 1.05 },
  iloilo: { lat: 10.7202, lng: 122.5621, zone: 'visayas', label: 'Iloilo', roadFactor: 1.05 },
  capiz: { lat: 11.45, lng: 122.68, zone: 'visayas', label: 'Capiz', roadFactor: 1.05 },
  aklan: { lat: 11.65, lng: 122.35, zone: 'visayas', label: 'Aklan', roadFactor: 1.05 },
  antique: { lat: 11.0, lng: 122.1, zone: 'visayas', label: 'Antique', roadFactor: 1.05 },
  guimaras: { lat: 10.57, lng: 122.6, zone: 'visayas', label: 'Guimaras', roadFactor: 1.05 },
  siquijor: { lat: 9.21, lng: 123.51, zone: 'visayas', label: 'Siquijor', roadFactor: 1.05 },
  leyte: { lat: 11.1, lng: 124.85, zone: 'visayas', label: 'Leyte', roadFactor: 1.05 },
  'southern leyte': { lat: 10.35, lng: 125.05, zone: 'visayas', label: 'Southern Leyte', roadFactor: 1.05 },
  samar: { lat: 11.8, lng: 125.0, zone: 'visayas', label: 'Samar', roadFactor: 1.05 },
  'eastern samar': { lat: 11.65, lng: 125.45, zone: 'visayas', label: 'Eastern Samar', roadFactor: 1.05 },
  'northern samar': { lat: 12.45, lng: 124.65, zone: 'visayas', label: 'Northern Samar', roadFactor: 1.05 },
  biliran: { lat: 11.58, lng: 124.48, zone: 'visayas', label: 'Biliran', roadFactor: 1.05 },
  'metro manila': { lat: 14.5995, lng: 120.9842, zone: 'ncr_luzon', label: 'Metro Manila (NCR)', roadFactor: 1.02 },
  ncr: { lat: 14.5995, lng: 120.9842, zone: 'ncr_luzon', label: 'Metro Manila (NCR)', roadFactor: 1.02 },
  rizal: { lat: 14.6, lng: 121.22, zone: 'ncr_luzon', label: 'Rizal', roadFactor: 1.04 },
  cavite: { lat: 14.3, lng: 120.9, zone: 'ncr_luzon', label: 'Cavite', roadFactor: 1.04 },
  laguna: { lat: 14.22, lng: 121.3, zone: 'ncr_luzon', label: 'Laguna', roadFactor: 1.04 },
  batangas: { lat: 13.85, lng: 121.1, zone: 'ncr_luzon', label: 'Batangas', roadFactor: 1.05 },
  quezon: { lat: 14.0, lng: 121.9, zone: 'ncr_luzon', label: 'Quezon', roadFactor: 1.05 },
  bulacan: { lat: 14.9, lng: 120.95, zone: 'ncr_luzon', label: 'Bulacan', roadFactor: 1.04 },
  pampanga: { lat: 15.08, lng: 120.66, zone: 'ncr_luzon', label: 'Pampanga', roadFactor: 1.05 },
  bataan: { lat: 14.68, lng: 120.45, zone: 'ncr_luzon', label: 'Bataan', roadFactor: 1.05 },
  zambales: { lat: 15.25, lng: 120.1, zone: 'ncr_luzon', label: 'Zambales', roadFactor: 1.05 },
  tarlac: { lat: 15.5, lng: 120.55, zone: 'ncr_luzon', label: 'Tarlac', roadFactor: 1.05 },
  'nueva ecija': { lat: 15.58, lng: 121.05, zone: 'ncr_luzon', label: 'Nueva Ecija', roadFactor: 1.05 },
  aurora: { lat: 15.75, lng: 121.55, zone: 'ncr_luzon', label: 'Aurora', roadFactor: 1.05 },
  pangasinan: { lat: 15.95, lng: 120.33, zone: 'ncr_luzon', label: 'Pangasinan', roadFactor: 1.06 },
  'la union': { lat: 16.6, lng: 120.33, zone: 'ncr_luzon', label: 'La Union', roadFactor: 1.06 },
  benguet: { lat: 16.45, lng: 120.62, zone: 'ncr_luzon', label: 'Benguet', roadFactor: 1.06 },
  'ilocos sur': { lat: 17.35, lng: 120.48, zone: 'ncr_luzon', label: 'Ilocos Sur', roadFactor: 1.06 },
  'ilocos norte': { lat: 18.18, lng: 120.68, zone: 'ncr_luzon', label: 'Ilocos Norte', roadFactor: 1.06 },
  cagayan: { lat: 17.9, lng: 121.75, zone: 'ncr_luzon', label: 'Cagayan', roadFactor: 1.06 },
  isabela: { lat: 16.95, lng: 121.85, zone: 'ncr_luzon', label: 'Isabela', roadFactor: 1.06 },
  'nueva vizcaya': { lat: 16.48, lng: 121.15, zone: 'ncr_luzon', label: 'Nueva Vizcaya', roadFactor: 1.06 },
  quirino: { lat: 16.3, lng: 121.55, zone: 'ncr_luzon', label: 'Quirino', roadFactor: 1.06 },
  abra: { lat: 17.58, lng: 120.65, zone: 'ncr_luzon', label: 'Abra', roadFactor: 1.06 },
  ifugao: { lat: 16.82, lng: 121.18, zone: 'ncr_luzon', label: 'Ifugao', roadFactor: 1.06 },
  kalinga: { lat: 17.45, lng: 121.35, zone: 'ncr_luzon', label: 'Kalinga', roadFactor: 1.06 },
  'mountain province': { lat: 17.08, lng: 121.05, zone: 'ncr_luzon', label: 'Mountain Province', roadFactor: 1.06 },
  apayao: { lat: 18.1, lng: 121.15, zone: 'ncr_luzon', label: 'Apayao', roadFactor: 1.06 },
  'camarines norte': { lat: 14.12, lng: 122.75, zone: 'ncr_luzon', label: 'Camarines Norte', roadFactor: 1.05 },
  'camarines sur': { lat: 13.62, lng: 123.2, zone: 'ncr_luzon', label: 'Camarines Sur', roadFactor: 1.05 },
  albay: { lat: 13.18, lng: 123.68, zone: 'ncr_luzon', label: 'Albay', roadFactor: 1.05 },
  sorsogon: { lat: 12.97, lng: 124.0, zone: 'ncr_luzon', label: 'Sorsogon', roadFactor: 1.05 },
  catanduanes: { lat: 13.7, lng: 124.22, zone: 'ncr_luzon', label: 'Catanduanes', roadFactor: 1.05 },
  masbate: { lat: 12.35, lng: 123.62, zone: 'ncr_luzon', label: 'Masbate', roadFactor: 1.05 },
  palawan: { lat: 9.75, lng: 118.75, zone: 'ncr_luzon', label: 'Palawan', roadFactor: 1.05 },
  'oriental mindoro': { lat: 13.1, lng: 121.25, zone: 'ncr_luzon', label: 'Oriental Mindoro', roadFactor: 1.05 },
  'occidental mindoro': { lat: 13.0, lng: 120.85, zone: 'ncr_luzon', label: 'Occidental Mindoro', roadFactor: 1.05 },
  marinduque: { lat: 13.4, lng: 121.95, zone: 'ncr_luzon', label: 'Marinduque', roadFactor: 1.05 },
  romblon: { lat: 12.55, lng: 122.27, zone: 'ncr_luzon', label: 'Romblon', roadFactor: 1.05 },
  batanes: { lat: 20.45, lng: 121.97, zone: 'ncr_luzon', label: 'Batanes', roadFactor: 1.05 },
};

export const POPULAR_CITY_SUGGESTIONS = [
  'Davao City',
  'Panabo City',
  'Tagum City',
  'Digos City',
  'Island Garden City of Samal',
  'Mati City',
  'General Santos City',
  'Koronadal City',
  'Kidapawan City',
  'Cotabato City',
  'Cagayan de Oro City',
  'Butuan City',
  'Iligan City',
  'Surigao City',
  'Zamboanga City',
  'Cebu City',
  'Mandaue City',
  'Iloilo City',
  'Bacolod City',
  'Tacloban City',
  'Manila',
  'Quezon City',
  'Makati City',
  'Taguig City',
  'Pasig City',
  'Baguio City',
];

export const POPULAR_PROVINCE_SUGGESTIONS = [
  'Davao del Sur',
  'Davao del Norte',
  'Davao de Oro',
  'Davao Oriental',
  'Davao Occidental',
  'South Cotabato',
  'Sarangani',
  'Cotabato',
  'Bukidnon',
  'Misamis Oriental',
  'Agusan del Norte',
  'Surigao del Sur',
  'Zamboanga del Sur',
  'Cebu',
  'Bohol',
  'Iloilo',
  'Negros Occidental',
  'Leyte',
  'Metro Manila',
  'Cavite',
  'Laguna',
  'Rizal',
  'Bulacan',
  'Pampanga',
  'Batangas',
  'Benguet',
];

function normalizeLoc(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[.,-]+/g, ' ')
    .replace(/\b(city of|city|municipality of|municipality|province of|brgy|barangay)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function roundToNearestFivePesos(pesos: number): number {
  return Math.max(0, Math.round(pesos / 5) * 5);
}

function resolveFromPostalCode(postalRaw: string): GeoPoint | null {
  const digits = postalRaw.replace(/\D/g, '');
  if (digits.length < 4) return null;
  const zip = Number(digits.slice(0, 4));
  if (!Number.isFinite(zip)) return null;

  if (zip >= 8000 && zip <= 8001) {
    return { lat: 7.0712293, lng: 125.6187042, zone: 'davao_city', label: 'Davao City (ZIP 8000)', roadFactor: 1.15 };
  }
  if (zip >= 8002 && zip <= 8099) {
    return { lat: 6.75, lng: 125.35, zone: 'davao_region', label: 'Davao del Sur / Occidental', roadFactor: 1.25 };
  }
  if (zip >= 8100 && zip <= 8299) {
    return { lat: 7.38, lng: 125.85, zone: 'davao_region', label: 'Davao del Norte / Oriental / de Oro', roadFactor: 1.28 };
  }
  if (zip >= 8300 && zip <= 8999) {
    return { lat: 8.85, lng: 125.65, zone: 'mindanao', label: 'Caraga / Eastern Mindanao', roadFactor: 1.3 };
  }
  if (zip >= 9500 && zip <= 9599) {
    return { lat: 6.18, lng: 125.05, zone: 'mindanao', label: 'South Cotabato / Sarangani', roadFactor: 1.26 };
  }
  if (zip >= 9000 && zip <= 9899) {
    return { lat: 8.15, lng: 124.65, zone: 'mindanao', label: 'Northern / Central Mindanao', roadFactor: 1.32 };
  }
  if (zip >= 7000 && zip <= 7399) {
    return { lat: 7.45, lng: 122.8, zone: 'mindanao', label: 'Zamboanga Peninsula', roadFactor: 1.35 };
  }
  if (zip >= 5300 && zip <= 5399) {
    return { lat: 9.74, lng: 118.74, zone: 'ncr_luzon', label: 'Palawan (MIMAROPA)', roadFactor: 1.05 };
  }
  if (zip >= 5000 && zip <= 6999) {
    return { lat: 10.45, lng: 123.6, zone: 'visayas', label: 'Visayas', roadFactor: 1.05 };
  }
  if (zip >= 400 && zip <= 1999) {
    return { lat: 14.5995, lng: 120.9842, zone: 'ncr_luzon', label: 'Metro Manila (NCR)', roadFactor: 1.02 };
  }
  if (zip >= 2000 && zip <= 4999) {
    return { lat: 14.9, lng: 120.85, zone: 'ncr_luzon', label: 'Luzon', roadFactor: 1.05 };
  }
  return null;
}

function resolveGeoPoint(addressInput: {
  shippingAddress?: string;
  city?: string;
  province?: string;
  postalCode?: string;
}): { point: GeoPoint | null; isEstimated: boolean } {
  const streetNorm = normalizeLoc(addressInput.shippingAddress || '');
  const cityRaw = (addressInput.city || '').trim();
  const cityNorm = normalizeLoc(cityRaw);
  const provRaw = (addressInput.province || '').trim();
  const provNorm = normalizeLoc(provRaw);
  const postal = (addressInput.postalCode || '').trim();

  // 0. Check known Davao/Region landmarks mentioned in address first for accurate local pin
  const combinedNorm = `${streetNorm} ${cityNorm}`.trim();
  for (const lm of DAVAO_LANDMARKS) {
    if (lm.keywords.some((kw) => combinedNorm.includes(kw))) {
      return {
        point: {
          lat: lm.lat,
          lng: lm.lng,
          zone: lm.lat > 7.25 || lm.lat < 6.85 ? 'davao_region' : 'davao_city',
          label: lm.label,
          roadFactor: 1.18,
        },
        isEstimated: false,
      };
    }
  }

  // 1. If buyer is in Davao City, check barangay/district for tighter km distance
  if (
    cityNorm === 'davao' ||
    cityNorm.includes('davao') ||
    postal.startsWith('8000')
  ) {
    for (const [key, pt] of Object.entries(DAVAO_DISTRICTS)) {
      if (streetNorm.includes(key) || cityNorm.includes(key)) {
        return { point: pt, isEstimated: false };
      }
    }
    return {
      point: { lat: 7.0712293, lng: 125.6187042, zone: 'davao_city', label: 'Davao City', roadFactor: 1.15 },
      isEstimated: false,
    };
  }

  // 2. Check district keywords directly in city or street even if city wasn't "Davao City"
  for (const [key, pt] of Object.entries(DAVAO_DISTRICTS)) {
    if (cityNorm === key || (provNorm.includes('davao del sur') && streetNorm.includes(key))) {
      return { point: pt, isEstimated: false };
    }
  }

  // 3. Exact or substring city match (disambiguated by explicit province if needed)
  let cityMatch: GeoPoint | null = null;
  if (cityNorm) {
    if (PH_CITIES[cityNorm]) {
      cityMatch = PH_CITIES[cityNorm];
    } else if (PH_CITIES[cityRaw.toLowerCase().trim()]) {
      cityMatch = PH_CITIES[cityRaw.toLowerCase().trim()];
    } else {
      for (const [key, pt] of Object.entries(PH_CITIES)) {
        if (cityNorm.includes(key) || key.includes(cityNorm)) {
          cityMatch = pt;
          break;
        }
      }
    }
  }

  // 4. Province match (exact or substring)
  let provMatch: GeoPoint | null = null;
  if (provNorm) {
    if (PH_PROVINCES[provNorm]) {
      provMatch = PH_PROVINCES[provNorm];
    } else if (PH_PROVINCES[provRaw.toLowerCase().trim()]) {
      provMatch = PH_PROVINCES[provRaw.toLowerCase().trim()];
    } else {
      for (const [key, pt] of Object.entries(PH_PROVINCES)) {
        if (provNorm.includes(key) || key.includes(provNorm)) {
          provMatch = pt;
          break;
        }
      }
    }
  }

  if (cityMatch && (!provMatch || cityMatch.zone === provMatch.zone)) {
    return { point: cityMatch, isEstimated: false };
  }
  if (provMatch) {
    return { point: provMatch, isEstimated: false };
  }
  if (cityMatch) {
    return { point: cityMatch, isEstimated: false };
  }

  // 5. Postal code match
  const zipPoint = resolveFromPostalCode(postal);
  if (zipPoint) {
    return { point: zipPoint, isEstimated: false };
  }

  return { point: null, isEstimated: true };
}

export function detectAddressLandmark(params: {
  shippingAddress?: string;
  city?: string;
  province?: string;
  postalCode?: string;
  lat?: number | null;
  lng?: number | null;
}): string {
  const streetNorm = normalizeLoc(params.shippingAddress || '');
  const cityNorm = normalizeLoc(params.city || '');
  const combinedNorm = `${streetNorm} ${cityNorm}`.trim();

  for (const lm of DAVAO_LANDMARKS) {
    if (lm.keywords.some((kw) => combinedNorm.includes(kw))) {
      return `Near ${lm.label}`;
    }
  }

  const rawAddress = (params.shippingAddress || '').trim();
  const subdMatch = rawAddress.match(/\b([A-Za-z0-9'.-]+\s+(?:Subdivision|Subd\.?|Village|Homes|Heights|Executive|Residences|Compound|Phase\s+\d+))\b/i);
  if (subdMatch?.[1]) {
    return `Near ${subdMatch[1].trim()}`;
  }

  const brgyMatch = rawAddress.match(/\b(?:Brgy\.?|Barangay)\s+([A-Za-z0-9'.-]+(?:\s+[A-Za-z0-9'.-]+){0,2})/i);
  if (brgyMatch?.[1]) {
    const cleanBrgy = brgyMatch[1].replace(/[,.]+$/, '').trim();
    return `Brgy. ${cleanBrgy}${params.city ? `, ${params.city.trim()}` : ''}`;
  }

  for (const [, pt] of Object.entries(DAVAO_DISTRICTS)) {
    const keyPart = pt.label.split(',')[0].toLowerCase();
    if (combinedNorm.includes(keyPart)) {
      return `Near ${pt.label}`;
    }
  }

  const hasValidCoords =
    typeof params.lat === 'number' &&
    typeof params.lng === 'number' &&
    Number.isFinite(params.lat) &&
    Number.isFinite(params.lng);

  if (hasValidCoords) {
    let closestLm: KnownLandmark | null = null;
    let closestKm = Number.POSITIVE_INFINITY;
    for (const lm of DAVAO_LANDMARKS) {
      const d = haversineKm(params.lat as number, params.lng as number, lm.lat, lm.lng);
      if (d < closestKm) {
        closestKm = d;
        closestLm = lm;
      }
    }
    if (closestLm && closestKm <= 3.0) {
      return closestKm <= 0.45
        ? `At ${closestLm.label}`
        : `Near ${closestLm.label} (~${closestKm.toFixed(1)} km)`;
    }

    let closestDist: GeoPoint | null = null;
    let distKm = Number.POSITIVE_INFINITY;
    for (const pt of Object.values(DAVAO_DISTRICTS)) {
      const d = haversineKm(params.lat as number, params.lng as number, pt.lat, pt.lng);
      if (d < distKm) {
        distKm = d;
        closestDist = pt;
      }
    }
    if (closestDist && distKm <= 6.0) {
      return `Near ${closestDist.label}`;
    }
  }

  const { point } = resolveGeoPoint({
    shippingAddress: params.shippingAddress,
    city: params.city,
    province: params.province,
    postalCode: params.postalCode,
  });
  if (point) {
    return `Near ${point.label}`;
  }
  const cityLabel = [params.city?.trim(), params.province?.trim()].filter(Boolean).join(', ');
  return cityLabel ? `Near ${cityLabel}` : '';
}

export function resolveFallbackLocationPoint(addressInput: {
  shippingAddress?: string;
  city?: string;
  province?: string;
  postalCode?: string;
}): { lat: number; lng: number; label: string; isEstimated: boolean; landmark: string } {
  const { point, isEstimated } = resolveGeoPoint(addressInput);
  const landmark = detectAddressLandmark({
    ...addressInput,
    lat: point?.lat ?? null,
    lng: point?.lng ?? null,
  });
  if (point) {
    return { lat: point.lat, lng: point.lng, label: point.label, isEstimated, landmark };
  }
  return {
    lat: STORE_ORIGIN.lat,
    lng: STORE_ORIGIN.lng,
    label: [addressInput.city, addressInput.province].filter(Boolean).join(', ') || STORE_ORIGIN.city,
    isEstimated: true,
    landmark,
  };
}

function inferZoneFromCoords(lat: number, lng: number): Exclude<ShippingZoneId, 'pickup'> {
  const dist = haversineKm(STORE_ORIGIN.lat, STORE_ORIGIN.lng, lat, lng);
  if (dist <= 28) return 'davao_city';
  if (dist <= 135 && lat <= 8.1 && lng >= 125.0) return 'davao_region';
  if (lat < 9.95 && lng >= 121.5) return 'mindanao';
  if (lat >= 9.0 && lat < 12.6 && lng >= 121.8 && lng <= 126.0) return 'visayas';
  return 'ncr_luzon';
}

const PH_DEFAULT_POSTAL_BY_CITY: Record<string, string> = {
  'davao city': '8000',
  davao: '8000',
  panabo: '8105',
  tagum: '8100',
  samal: '8119',
  digos: '8002',
  mati: '8200',
  'general santos': '9500',
  koronadal: '9506',
  kidapawan: '9400',
  'cotabato city': '9600',
  'cagayan de oro': '9000',
  iligan: '9200',
  butuan: '8600',
  surigao: '8400',
  zamboanga: '7000',
  'cebu city': '6000',
  cebu: '6000',
  mandaue: '6014',
  'lapu lapu': '6015',
  iloilo: '5000',
  bacolod: '6100',
  tacloban: '6500',
  manila: '1000',
  'quezon city': '1100',
  makati: '1200',
  taguig: '1630',
  pasig: '1600',
  baguio: '2600',
};

const PH_DEFAULT_PROVINCE_BY_CITY: Record<string, string> = {
  'davao city': 'Davao del Sur',
  davao: 'Davao del Sur',
  panabo: 'Davao del Norte',
  tagum: 'Davao del Norte',
  samal: 'Davao del Norte',
  digos: 'Davao del Sur',
  mati: 'Davao Oriental',
  'general santos': 'South Cotabato',
  koronadal: 'South Cotabato',
  kidapawan: 'Cotabato',
  'cotabato city': 'Maguindanao del Norte',
  'cagayan de oro': 'Misamis Oriental',
  iligan: 'Lanao del Norte',
  butuan: 'Agusan del Norte',
  surigao: 'Surigao del Norte',
  zamboanga: 'Zamboanga del Sur',
  'cebu city': 'Cebu',
  cebu: 'Cebu',
  mandaue: 'Cebu',
  iloilo: 'Iloilo',
  bacolod: 'Negros Occidental',
  tacloban: 'Leyte',
  manila: 'Metro Manila',
  'quezon city': 'Metro Manila',
  makati: 'Metro Manila',
  taguig: 'Metro Manila',
  pasig: 'Metro Manila',
  baguio: 'Benguet',
};

export function inferPhilippinePostalCode(city: string, province: string): string {
  const cityNorm = normalizeLoc(city);
  const provNorm = normalizeLoc(province);
  if (cityNorm && PH_DEFAULT_POSTAL_BY_CITY[cityNorm]) {
    return PH_DEFAULT_POSTAL_BY_CITY[cityNorm];
  }
  for (const [k, code] of Object.entries(PH_DEFAULT_POSTAL_BY_CITY)) {
    if (cityNorm.includes(k)) return code;
  }
  if (provNorm.includes('davao del sur')) return '8000';
  if (provNorm.includes('davao del norte')) return '8100';
  if (provNorm.includes('davao de oro') || provNorm.includes('compostela')) return '8800';
  if (provNorm.includes('davao oriental')) return '8200';
  if (provNorm.includes('davao occidental')) return '8012';
  if (provNorm.includes('metro manila') || provNorm === 'ncr') return '1000';
  if (provNorm.includes('cebu')) return '6000';
  return '8000';
}

export function inferApproximateAddressFromCoords(
  lat: number,
  lng: number
): {
  formattedAddress: string;
  streetAddress: string;
  city: string;
  province: string;
  postalCode: string;
} {
  // Check Davao City barangays/districts first if within 35 km of Davao Hub
  const distToHub = haversineKm(STORE_ORIGIN.lat, STORE_ORIGIN.lng, lat, lng);
  if (distToHub <= 35) {
    let bestDistrict = DAVAO_DISTRICTS.poblacion;
    let bestKm = Number.POSITIVE_INFINITY;
    for (const pt of Object.values(DAVAO_DISTRICTS)) {
      const d = haversineKm(lat, lng, pt.lat, pt.lng);
      if (d < bestKm) {
        bestKm = d;
        bestDistrict = pt;
      }
    }
    const districtName = bestDistrict.label.replace(/,\s*Davao City$/i, '').trim();
    const streetAddress = `Brgy. ${districtName} Area (GPS ${lat.toFixed(5)}, ${lng.toFixed(5)})`;
    return {
      formattedAddress: `${districtName}, Davao City, Davao del Sur 8000`,
      streetAddress,
      city: 'Davao City',
      province: 'Davao del Sur',
      postalCode: '8000',
    };
  }

  let bestCityKey = 'davao city';
  let bestCityPoint = PH_CITIES['davao city'];
  let bestDist = Number.POSITIVE_INFINITY;
  for (const [key, pt] of Object.entries(PH_CITIES)) {
    const d = haversineKm(lat, lng, pt.lat, pt.lng);
    if (d < bestDist) {
      bestDist = d;
      bestCityKey = key;
      bestCityPoint = pt;
    }
  }

  const labelParts = bestCityPoint.label.split(',').map((s) => s.trim()).filter(Boolean);
  const city = labelParts[0] || 'Davao City';
  const province =
    labelParts[1] ||
    PH_DEFAULT_PROVINCE_BY_CITY[bestCityKey] ||
    (bestCityPoint.zone === 'ncr_luzon' ? 'Metro Manila' : 'Davao del Sur');
  const postalCode = inferPhilippinePostalCode(city, province);
  const streetAddress = `Near ${city} (GPS ${lat.toFixed(5)}, ${lng.toFixed(5)})`;

  return {
    formattedAddress: `${city}, ${province} ${postalCode}`,
    streetAddress,
    city,
    province,
    postalCode,
  };
}

export function calculateShippingQuote(params: {
  fulfillmentMethod: 'pickup' | 'delivery';
  subtotalCentavos: number;
  shippingAddress?: string;
  city?: string;
  province?: string;
  postalCode?: string;
  customerLat?: number | null;
  customerLng?: number | null;
  config?: ShippingConfigInput;
}): ShippingQuote {
  const rawMode = params.config?.mode;
  const mode = rawMode === 'flat' ? 'flat' : rawMode === 'distance' ? 'distance' : 'free';
  const baseFeeCentavos = Math.max(0, Number(params.config?.baseFeeCentavos ?? 0));
  const flatFeeCentavos = Math.max(0, Number(params.config?.flatFeeCentavos ?? 0));
  const freeThresholdCentavos = Math.max(0, Number(params.config?.freeThresholdCentavos ?? 0));

  if (params.fulfillmentMethod === 'pickup') {
    return {
      zoneId: 'pickup',
      zoneLabel: 'Store Pick Up',
      courierName: 'DAVAO TECH BARGAIN Counter',
      etaText: 'Ready within 1–2 hrs after confirmation',
      distanceKm: 0,
      matchedLocationLabel: 'Davao City Store Counter',
      isEstimated: false,
      freeShippingApplied: true,
      originalFeeCentavos: 0,
      shippingFeeCentavos: 0,
    };
  }

  if (mode === 'free') {
    return {
      zoneId: 'davao_city',
      zoneLabel: 'No Shipping Fee',
      courierName: 'Direct Store Delivery / Courier',
      etaText: 'Standard Delivery',
      distanceKm: 0,
      matchedLocationLabel: [params.city, params.province].filter(Boolean).join(', ') || 'Philippines',
      isEstimated: false,
      freeShippingApplied: true,
      originalFeeCentavos: 0,
      shippingFeeCentavos: 0,
    };
  }

  const qualifiesFree = freeThresholdCentavos > 0 && params.subtotalCentavos >= freeThresholdCentavos;

  if (mode === 'flat') {
    return {
      zoneId: 'davao_region',
      zoneLabel: 'Standard Flat Rate Delivery',
      courierName: 'Standard Partner Courier',
      etaText: '2–5 Days Nationwide',
      distanceKm: 0,
      matchedLocationLabel: [params.city, params.province].filter(Boolean).join(', ') || 'Philippines',
      isEstimated: !params.city && !params.province,
      freeShippingApplied: qualifiesFree,
      originalFeeCentavos: flatFeeCentavos,
      shippingFeeCentavos: qualifiesFree ? 0 : flatFeeCentavos,
    };
  }

  const hasValidCoords =
    typeof params.customerLat === 'number' &&
    typeof params.customerLng === 'number' &&
    Number.isFinite(params.customerLat) &&
    Number.isFinite(params.customerLng) &&
    Math.abs(params.customerLat) <= 90 &&
    Math.abs(params.customerLng) <= 180;

  const resolved = resolveGeoPoint({
    shippingAddress: params.shippingAddress,
    city: params.city,
    province: params.province,
    postalCode: params.postalCode,
  });

  const point: GeoPoint | null = hasValidCoords
    ? {
        lat: params.customerLat as number,
        lng: params.customerLng as number,
        zone: resolved.point?.zone ?? inferZoneFromCoords(params.customerLat as number, params.customerLng as number),
        label:
          [params.city, params.province].filter(Boolean).join(', ') ||
          resolved.point?.label ||
          'Pinned GPS Location',
        roadFactor: resolved.point?.roadFactor ?? 1.18,
      }
    : resolved.point;
  const isEstimated = hasValidCoords ? false : resolved.isEstimated;

  if (!point) {
    // Default starting estimate (Davao City base rate) until buyer enters location
    const startingPesos = roundToNearestFivePesos(baseFeeCentavos / 100 + 10);
    const startingCentavos = startingPesos * 100;
    return {
      zoneId: 'davao_city',
      zoneLabel: 'Distance-Based Auto Rate',
      courierName: 'Auto-assigned by location',
      etaText: '1–8 Days depending on distance',
      distanceKm: 8,
      matchedLocationLabel: 'Enter City & Province to compute',
      isEstimated: true,
      freeShippingApplied: qualifiesFree,
      originalFeeCentavos: startingCentavos,
      shippingFeeCentavos: qualifiesFree ? 0 : startingCentavos,
    };
  }

  const rawKm = haversineKm(STORE_ORIGIN.lat, STORE_ORIGIN.lng, point.lat, point.lng);
  const adjustedKm = Math.max(
    point.zone === 'davao_city' ? (hasValidCoords ? 1 : 5) : 25,
    Math.round(rawKm * (point.roadFactor ?? 1.15))
  );

  const basePesos = baseFeeCentavos / 100;
  let computedPesos = basePesos;
  let zoneLabel = 'Davao City Metro';
  let courierName = 'Davao Express Rider';
  let etaText = 'Same Day – 1 Day';

  switch (point.zone) {
    case 'davao_city': {
      computedPesos = basePesos + roundToNearestFivePesos(Math.min(35, adjustedKm * 1.25));
      zoneLabel = 'Within Davao City';
      courierName = 'Davao Express Rider / J&T Local';
      etaText = adjustedKm <= 15 ? 'Same Day – 1 Day' : '1–2 Days';
      break;
    }
    case 'davao_region': {
      computedPesos = basePesos + 25 + roundToNearestFivePesos(adjustedKm * 0.45);
      zoneLabel = 'Davao Region (Nearby Province)';
      courierName = 'J&T Express / Davao Courier';
      etaText = '1–3 Days';
      break;
    }
    case 'mindanao': {
      computedPesos = basePesos + 55 + roundToNearestFivePesos(adjustedKm * 0.16);
      zoneLabel = 'Mindanao Regional';
      courierName = 'J&T Express / Flash Express';
      etaText = '2–4 Days';
      break;
    }
    case 'visayas': {
      computedPesos = basePesos + 115 + roundToNearestFivePesos(adjustedKm * 0.06);
      zoneLabel = 'Visayas Inter-Island (Air/Sea)';
      courierName = 'J&T / LBC Inter-Island';
      etaText = '4–6 Days';
      break;
    }
    case 'ncr_luzon': {
      computedPesos = basePesos + 150 + roundToNearestFivePesos(adjustedKm * 0.05);
      zoneLabel = 'Metro Manila & Luzon (Air Cargo)';
      courierName = 'LBC Express / J&T Air Cargo';
      etaText = '5–8 Days';
      break;
    }
  }

  const originalFeeCentavos = Math.max(0, Math.round(computedPesos) * 100);
  return {
    zoneId: point.zone,
    zoneLabel,
    courierName,
    etaText,
    distanceKm: adjustedKm,
    matchedLocationLabel: point.label,
    isEstimated,
    freeShippingApplied: qualifiesFree,
    originalFeeCentavos,
    shippingFeeCentavos: qualifiesFree ? 0 : originalFeeCentavos,
  };
}
