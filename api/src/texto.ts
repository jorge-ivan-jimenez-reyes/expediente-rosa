/** Para comparar texto escrito a mano: sin acentos, mayúsculas ni espacios en las orillas. */
export const clave = (s: string) => (s ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();
/** «San Martín Peras» y «san  martin peras» son la misma. Todo lo que busca por comunidad usa esta llave. */
export const claveComunidad = (c: string) => clave(c).replace(/\s+/g, ' ');
