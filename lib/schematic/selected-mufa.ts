import type { EsquemaCubiertaJSON } from "./mufa-field-data"

// Puente simple entre el panel de la mufa en el mapa y la página
// /dashboard/mufa: guarda el esquema de la mufa que se acaba de seleccionar
// para que esa página lo lea al abrirse, en vez de usar el mockup fijo.
const KEY = "gismart_selected_mufa"

export function setSelectedMufaSchema(schema: EsquemaCubiertaJSON) {
  if (typeof window === "undefined") return
  sessionStorage.setItem(KEY, JSON.stringify(schema))
}

export function getSelectedMufaSchema(): EsquemaCubiertaJSON | null {
  if (typeof window === "undefined") return null
  const raw = sessionStorage.getItem(KEY)
  if (!raw) return null
  try {
    return JSON.parse(raw) as EsquemaCubiertaJSON
  } catch {
    return null
  }
}
