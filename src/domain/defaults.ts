import type { Account } from './account';
import type { Category } from './category';

/** Id fijo del registro `settings`. */
export const SETTINGS_ID = '1f432634-85f6-4ad1-8fb8-4e1ffdf97749';

// UUID fijos (generados una vez): sembrar dos veces sobrescribe con lo mismo y no duplica.
export const DEFAULT_ACCOUNTS: readonly Account[] = [
  { id: '930cae68-5439-4397-929f-80ec0d5c5314', name: 'Efectivo', type: 'cash', currency: 'ARS', archived: false },
  { id: 'a3b1bb98-ed26-4937-8e9c-970d2dc1023d', name: 'Mercado Pago', type: 'wallet', currency: 'ARS', archived: false },
  { id: '250703d4-7271-41b5-ab31-ff98de85087c', name: 'Banco', type: 'bank', currency: 'ARS', archived: false },
];

export const DEFAULT_CATEGORIES: readonly Category[] = [
  { id: '3198849c-b282-4d9a-8529-11ff33a30e68', name: 'Supermercado', icon: '🛒', kind: 'expense', archived: false },
  { id: '3c50240a-9293-4cb5-bfca-8d95ce9309dc', name: 'Comida afuera y delivery', icon: '🍔', kind: 'expense', archived: false },
  { id: '1b57336d-5594-45b3-a8ac-99e36ad21894', name: 'Transporte', icon: '🚌', kind: 'expense', archived: false },
  { id: 'f21646a7-0315-49b5-a60c-d3d4e6d6daee', name: 'Servicios', icon: '💡', kind: 'expense', archived: false },
  { id: '0c3cc3dd-d258-4137-9277-49ef50fdd76d', name: 'Alquiler y expensas', icon: '🏠', kind: 'expense', archived: false },
  { id: '39f6f42d-09b0-4ae4-8ee6-60016d110086', name: 'Salud', icon: '💊', kind: 'expense', archived: false },
  { id: 'e60a07a2-7eb8-4d80-9ad7-32a815413a3f', name: 'Educación', icon: '📚', kind: 'expense', archived: false },
  { id: '49122c46-46c4-415b-ab01-011e08735e47', name: 'Salidas', icon: '🎉', kind: 'expense', archived: false },
  { id: 'aafaf5d4-6ff9-4db6-8bfa-ad80ea2501db', name: 'Ropa', icon: '👕', kind: 'expense', archived: false },
  { id: '4093717a-734f-490d-ab84-2fd5c25348ea', name: 'Suscripciones', icon: '📺', kind: 'expense', archived: false },
  { id: 'e8f95049-200c-43de-ba1e-ce59201d602a', name: 'Regalos', icon: '🎁', kind: 'expense', archived: false },
  { id: '7ea58afe-eeff-43c2-875b-be07aa760232', name: 'Otros gastos', icon: '📦', kind: 'expense', archived: false },
  { id: 'a59f6bc7-2946-4381-95b6-c89d8ea2e4e3', name: 'Sueldo', icon: '💼', kind: 'income', archived: false },
  { id: '334763b8-3e6e-4685-b2fe-2ac743056334', name: 'Trabajos extra', icon: '🛠️', kind: 'income', archived: false },
  { id: '8088604f-c757-4c47-b8a8-c852243776ac', name: 'Otros ingresos', icon: '💰', kind: 'income', archived: false },
];
