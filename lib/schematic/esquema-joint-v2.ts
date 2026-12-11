import { fiberColor, fiberColorByName, type FiberColor } from "./fiber-colors"
import type {
  CableCampoParseado,
  DivisorCampoParseado,
  EmpalmeCampoParseado,
  EmpalmeDirecto,
  EmpalmeEnDivisor,
  HiloCampoParseado,
  MufaCampoParseada,
  PuertoDivisorParseado,
  RolCableCampo,
} from "./mufa-field-data"

/**
 * Respuesta de `tab_fiber.fn_json_esquema_jointjs_v2`.
 *
 * Los puertos vienen planos en cada cable. `tipo_nodo` es lo que manda la
 * función hoy; `tipo_puerto` es el nombre previsto para la misma idea.
 * `es_libre` compacta los hilos sin fusión cuando `p_agrupar_libres` es true.
 */

export type PuertoJointV2 = {
  port_id: string
  es_libre?: boolean | null
  etiqueta?: string | null
  hilo_fin?: number | null
  hilo_ini?: number | null
  tipo_nodo?: string | null
  tipo_puerto?: string | null
  color_buffer?: string | null
  color_visual?: string | null
  numero_buffer?: number | null
  cantidad_hilos?: number | null
}

export type CableJointV2 = {
  id: string
  nombre?: string | null
  puertos?: PuertoJointV2[] | null
  cant_hilo?: number | null
  direccion?: string | null
}

export type EnlaceJointV2 = {
  color?: string | null
  es_agrupado?: boolean | null
  atenuacion_db?: number | null
  tipo_conexion?: string | null
  cantidad_hilos?: number | null
  source_port_id?: string | null
  target_port_id?: string | null
  etiqueta_enlace?: string | null
}

export type PuertoDivisorJointV2 = {
  port_id: string
  etiqueta?: string | null
  direccion?: string | null
  numero_puerto?: number | null
}

export type DivisorJointV2 = {
  id: string
  modelo?: string | null
  cod_divisor?: string | null
  puertos?: PuertoDivisorJointV2[] | null
}

export type EsquemaJointV2 = {
  cables: CableJointV2[]
  enlaces?: EnlaceJointV2[] | null
  cubierta?: {
    id?: string | null
    nivel?: number | null
    nombre?: string | null
    modo_agrupado?: boolean | null
  } | null
  divisores?: DivisorJointV2[] | null
}

export function esEsquemaJointV2(json: { cables?: unknown }): json is EsquemaJointV2 {
  if (!Array.isArray(json.cables) || json.cables.length === 0) return false
  return json.cables.every(
    (cable) =>
      cable !== null &&
      typeof cable === "object" &&
      Array.isArray((cable as CableJointV2).puertos) &&
      !("Buffers" in (cable as object)),
  )
}

function sinAcento(texto: string): string {
  return texto
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
}

function rolDe(direccion: string | null | undefined): RolCableCampo {
  const texto = sinAcento(direccion ?? "")
  if (texto.startsWith("sal") || texto === "out" || texto === "s") return "salida"
  return "entrada"
}

function colorDe(
  nombre: string | null | undefined,
  posicion: number,
  avisos: string[],
  contexto: string,
): FiberColor {
  if (nombre) {
    const conocido = fiberColorByName(nombre)
    if (conocido) return conocido
    avisos.push(`Color ITU desconocido "${nombre}" en ${contexto}; se usa el color por posición.`)
  }
  return fiberColor(posicion)
}

/** `LIBRE` no se conecta. `BUFFER` es el bloque. El resto es una fibra. */
function clasificarPuerto(puerto: PuertoJointV2): HiloCampoParseado["tipoPuerto"] {
  const declarado = sinAcento(puerto.tipo_puerto ?? "")
  if (declarado === "libre" || puerto.es_libre === true) return "LIBRE"
  if (declarado === "buffer" || sinAcento(puerto.tipo_nodo ?? "") === "buffer_grupo") return "BUFFER"
  return "HILO"
}

type ExtremoDivisor = {
  tipo: "divisor"
  divisorId: string
  numeroDivisor: number
  puertoId: string
  numeroPuerto: number
  lado: "entrada" | "salida"
}

type Extremo = { tipo: "hilo"; hilo: HiloCampoParseado } | ExtremoDivisor

function ladoDivisor(puerto: PuertoDivisorJointV2): "entrada" | "salida" {
  const texto = sinAcento(`${puerto.direccion ?? ""} ${puerto.etiqueta ?? ""}`)
  if (texto === "e" || texto.startsWith("e ") || texto.includes("entrada") || texto === "in" || texto.startsWith("in ")) {
    return "entrada"
  }
  return "salida"
}

export function parsearEsquemaJointV2(json: EsquemaJointV2): MufaCampoParseada {
  const avisos: string[] = []
  const porPuerto = new Map<string, Extremo>()
  const cables: CableCampoParseado[] = []

  for (const cable of json.cables) {
    if (!cable.id) {
      avisos.push("Se omitió un cable sin id.")
      continue
    }
    const rol = rolDe(cable.direccion)
    const codigo = cable.nombre?.trim() || cable.id
    const porBuffer = new Map<number, PuertoJointV2[]>()
    for (const puerto of cable.puertos ?? []) {
      const numero = puerto.numero_buffer ?? 0
      const lista = porBuffer.get(numero) ?? []
      lista.push(puerto)
      porBuffer.set(numero, lista)
    }

    const buffers = [...porBuffer.entries()]
      .sort(([a], [b]) => a - b)
      .map(([numero, puertos]) => {
        const hilos = puertos.map((puerto, indice) => {
          const tipoPuerto = clasificarPuerto(puerto)
          const cantidad = puerto.cantidad_hilos && puerto.cantidad_hilos > 0 ? puerto.cantidad_hilos : 1
          const numeroHilo = puerto.hilo_ini ?? indice + 1
          const hilo: HiloCampoParseado = {
            hiloId: puerto.port_id,
            portId: puerto.port_id,
            cableId: cable.id,
            cableCodigo: codigo,
            rol,
            buffer: numero,
            bufferId: `${cable.id}:B${numero}`,
            numero: numeroHilo,
            tipoPuerto,
            etiquetaBloque: puerto.etiqueta?.trim() || null,
            cantidadHilos: cantidad,
            color: colorDe(
              puerto.color_visual ?? puerto.color_buffer,
              numeroHilo,
              avisos,
              `${codigo} ${puerto.etiqueta ?? puerto.port_id}`,
            ),
          }
          porPuerto.set(puerto.port_id, { tipo: "hilo", hilo })
          return hilo
        })
        return {
          bufferId: `${cable.id}:B${numero}`,
          numero,
          color: colorDe(puertos[0]?.color_buffer, numero, avisos, `${codigo} buffer ${numero}`),
          hilos,
        }
      })

    const totalDeclarado = cable.cant_hilo
    const totalContado = buffers.reduce(
      (total, buffer) => total + buffer.hilos.reduce((suma, hilo) => suma + hilo.cantidadHilos, 0),
      0,
    )
    cables.push({
      id: cable.id,
      cableId: cable.id,
      codigo,
      rol,
      buffers,
      totalHilos: totalDeclarado && totalDeclarado > 0 ? totalDeclarado : totalContado,
    })
  }

  let salidasPrevias = 0
  const divisores: DivisorCampoParseado[] = (json.divisores ?? []).map((divisor, indice) => {
    const numero = indice + 1
    const id = `divisor-${divisor.id}`
    const entradas: PuertoDivisorParseado[] = []
    const salidas: PuertoDivisorParseado[] = []
    for (const puerto of divisor.puertos ?? []) {
      const lado = ladoDivisor(puerto)
      const lista = lado === "entrada" ? entradas : salidas
      const numeroPuerto = puerto.numero_puerto && puerto.numero_puerto > 0 ? puerto.numero_puerto : lista.length + 1
      lista.push({ puertoId: puerto.port_id, portId: puerto.port_id, numero: numeroPuerto, lado })
    }
    entradas.sort((a, b) => a.numero - b.numero)
    salidas.sort((a, b) => a.numero - b.numero)
    for (const puerto of salidas) {
      salidasPrevias += 1
      puerto.numeroGlobal = salidasPrevias
      porPuerto.set(puerto.portId, {
        tipo: "divisor",
        divisorId: id,
        numeroDivisor: numero,
        puertoId: puerto.portId,
        numeroPuerto: puerto.numero,
        lado: "salida",
      })
    }
    for (const puerto of entradas) {
      porPuerto.set(puerto.portId, {
        tipo: "divisor",
        divisorId: id,
        numeroDivisor: numero,
        puertoId: puerto.portId,
        numeroPuerto: puerto.numero,
        lado: "entrada",
      })
    }
    return {
      id,
      splitterId: divisor.id,
      numero,
      codigo: divisor.cod_divisor ?? null,
      modelo: divisor.modelo ?? null,
      entradas,
      salidas,
    }
  })

  const ocupados = new Set<string>()
  const empalmes: EmpalmeCampoParseado[] = []
  let directos = 0

  for (const [indice, enlace] of (json.enlaces ?? []).entries()) {
    const etiqueta = `Enlace ${indice + 1}`
    const origen = enlace.source_port_id ? porPuerto.get(enlace.source_port_id) : undefined
    const destino = enlace.target_port_id ? porPuerto.get(enlace.target_port_id) : undefined
    if (!origen || !destino) {
      avisos.push(`${etiqueta} ignorado: no se encontró uno de sus puertos.`)
      continue
    }
    if (origen.tipo === "divisor" && destino.tipo === "divisor") {
      avisos.push(`${etiqueta} ignorado: une dos puertos de divisor.`)
      continue
    }

    const extremos = [origen, destino]
    if (extremos.some((extremo) => extremo.tipo === "hilo" && extremo.hilo.tipoPuerto === "LIBRE")) {
      avisos.push(`${etiqueta} ignorado: llega a un bloque de hilos libres.`)
      continue
    }
    const claves = [enlace.source_port_id, enlace.target_port_id].filter((id): id is string => Boolean(id))
    if (claves.some((id) => ocupados.has(id))) {
      avisos.push(`${etiqueta} ignorado: uno de sus puertos ya está empalmado.`)
      continue
    }
    for (const id of claves) ocupados.add(id)

    const atenuacion = enlace.atenuacion_db ?? 0
    const tipoEmpalme = enlace.tipo_conexion ?? "Fusión"
    const agrupado = enlace.es_agrupado === true
    const cantidad = enlace.cantidad_hilos && enlace.cantidad_hilos > 0 ? enlace.cantidad_hilos : 1

    if (origen.tipo === "hilo" && destino.tipo === "hilo") {
      const entrada = origen.hilo.rol === "entrada" ? origen.hilo : destino.hilo
      const salida = origen.hilo.rol === "entrada" ? destino.hilo : origen.hilo
      if (entrada.rol === salida.rol) {
        avisos.push(`${etiqueta} ignorado: origen y destino son del mismo lado.`)
        continue
      }
      directos += 1
      const empalme: EmpalmeDirecto = {
        via: "directo",
        numero: directos,
        tipoEmpalme,
        atenuacion,
        origen: entrada,
        destino: salida,
        agrupado,
        cantidadHilos: cantidad,
      }
      empalmes.push(empalme)
      continue
    }

    const extremoHilo = origen.tipo === "hilo" ? origen : destino
    const extremoPuerto = origen.tipo === "divisor" ? origen : destino
    if (extremoHilo.tipo !== "hilo" || extremoPuerto.tipo !== "divisor") {
      avisos.push(`${etiqueta} ignorado: sus extremos no son un hilo y un puerto de divisor.`)
      continue
    }
    const hilo = extremoHilo.hilo
    const puerto = extremoPuerto
    const tramo: EmpalmeEnDivisor = {
      via: "divisor",
      divisorId: puerto.divisorId,
      numeroDivisor: puerto.numeroDivisor,
      puertoId: puerto.puertoId,
      numeroPuerto: puerto.numeroPuerto,
      lado: puerto.lado,
      tipoEmpalme,
      atenuacion,
      hilo,
    }
    empalmes.push(tramo)
  }

  const entradas = cables.filter((cable) => cable.rol === "entrada")
  const salidas = cables.filter((cable) => cable.rol === "salida")
  const cubierta = json.cubierta
  const nombre = cubierta?.nombre?.trim() || cubierta?.id || "cubierta"

  return {
    id: `MUFA-${nombre}`,
    mufaId: cubierta?.id ?? nombre,
    tipo: cubierta?.nivel != null ? `Nivel ${cubierta.nivel}` : "Cubierta",
    estado: cubierta?.modo_agrupado ? "Buffers agrupados" : "Operativa",
    capacidadBandejas: null,
    bandejasInstaladas: 0,
    conexionDirecta: divisores.length === 0,
    conexionPorDivisor: divisores.length > 0,
    divisoresInstalados: divisores.length,
    cables,
    entradas,
    salidas,
    bandejas: [],
    divisores,
    empalmes,
    avisos,
  }
}
