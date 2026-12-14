import { dia, shapes } from "@joint/core"

import {
  GEOMETRIA_TERMINACION,
  Terminacion,
  altoFilaPunto,
  altoTerminacion,
  centroPunto,
  crearTerminacion,
  type TrazaPunto,
} from "./terminal-shape"
import { Bandeja, GEOMETRIA_BANDEJA, altoBandeja, crearBandeja } from "./tray-shape"
import {
  ANCLA_SALIDA_DIVISOR,
  Divisor,
  GEOMETRIA_DIVISOR,
  altoDivisor,
  crearDivisor,
} from "./splitter-shape"
import type {
  CableCampoParseado,
  EmpalmeCampoParseado,
  EmpalmeDirecto,
  EmpalmeEnBandeja,
  EmpalmeEnDivisor,
  HiloCampoParseado,
  MufaCampoParseada,
} from "./mufa-field-data"
import { vocabulario, type TerminacionParseada } from "./network-data"
import { clavesRutaDeEmpalme } from "./rutas-empalme"
import { TEMA_CLARO, contornoHilo, type TemaLienzo } from "./tema-lienzo"

/**
 * Orquestación del grafo de una MUFA de campo: cables a los lados, bandejas
 * al centro y empalmes de solo lectura dibujados desde el JSON. Una cubierta
 * sin bandejas se dibuja con las dos columnas de cables juntas y las fusiones
 * de cable a cable.
 *
 * Sólo APIs de `@joint/core` (MPL-2.0).
 */

export const TIPO_EMPALME_CAMPO = "gismart.EmpalmeCampo"
const Z_EMPALME = 10

export type ModoEnrutamiento = "ortogonal" | "curvo"

const ESTILO = {
  grosorLinea: 1.75,
  opacidadLinea: 0.95,
  /**
   * El resplandor es un trazo ancho y translúcido del color del hilo debajo de
   * la línea. Un filtro `drop-shadow` en cada enlace daría lo mismo, pero con
   * cientos de líneas el desplazamiento y el zoom se vuelven lentos.
   */
  grosorBrillo: 5.5,
  opacidadBrillo: 0.2,
  /** Hilos que se pierden contra el fondo (el negro): brillo gris y más opaco. */
  grosorBrilloContorno: 4,
  opacidadBrilloContorno: 0.75,
  radioCodo: 12,
  /**
   * Fracción del hueco entre columnas a la que cae cada punto de control de
   * la curva. Con 0,5 los dos quedan en el medio: la línea sale y entra en
   * horizontal y nunca pasa más allá de la columna de destino.
   */
  fraccionControl: 0.5,
} as const

/**
 * Carriles del modo ortogonal: cada fusión baja o sube por su propia vertical,
 * como las pistas paralelas de un bus en un circuito impreso.
 */
const CARRILES = {
  /** Separación ideal entre carriles vecinos. */
  espaciado: 9,
  /** Si no caben, se juntan hasta este mínimo antes de ensanchar el hueco. */
  espaciadoMinimo: 3,
  /** Distancia libre entre el borde de cada tarjeta y el primer carril. */
  margen: 40,
} as const

const COLOR_BASE = "#94a3b8"

const ROUTER_NORMAL = { name: "normal" } as const satisfies dia.Link.Attributes["router"]

const CONECTOR_ORTOGONAL = {
  name: "rounded",
  args: { radius: ESTILO.radioCodo },
} as const satisfies dia.Link.Attributes["connector"]

/**
 * Curva de Bézier con tangentes horizontales fijas.
 *
 * El conector `curve` de JointJS, sin más, alarga la tangente en proporción a
 * la distancia entre los extremos. Entre columnas cercanas funcionaba, pero
 * sin bandejas un cable de 144 hilos mide unos 3.000 px de alto: una fusión
 * entre el hilo de arriba y uno de abajo tenía la tangente tan larga que la
 * curva atravesaba la columna de salida.
 *
 * Aquí la tangente depende solo del hueco horizontal. JointJS pone cada punto
 * de control a 2/3 de su tangente (tensión 0,5), así que para dejarlo a
 * `fraccionControl · dx` la tangente mide 1,5 veces eso. Todas las líneas de
 * un mismo tramo comparten los puntos de control en x, y por eso se agrupan
 * en paralelo, como un bus, en el centro del hueco.
 */
function conectorCurvo(dx: number): dia.Link.Attributes["connector"] {
  const tangente = 1.5 * ESTILO.fraccionControl * Math.max(dx, 40)
  return {
    name: "curve",
    args: {
      sourceTangent: { x: tangente, y: 0 },
      targetTangent: { x: -tangente, y: 0 },
    },
  }
}

/**
 * Vértices del modo ortogonal: sale en horizontal del puerto de origen, cambia
 * de altura por su carril y entra en horizontal al de destino. Sin carril (o
 * sin desnivel) la línea va recta.
 */
function verticesOrtogonales(link: dia.Link): dia.Point[] {
  const carril = link.get("carrilX")
  const yOrigen = link.get("yOrigen")
  const yDestino = link.get("yDestino")
  if (typeof carril !== "number" || typeof yOrigen !== "number" || typeof yDestino !== "number") {
    return []
  }
  if (Math.abs(yDestino - yOrigen) < 0.5) return []
  return [
    { x: carril, y: yOrigen },
    { x: carril, y: yDestino },
  ]
}

function marcadorDestino(relleno: string, contorno: string | null) {
  return {
    type: "path",
    d: "M 7 -3.5 0 0 7 3.5 Z",
    fill: relleno,
    stroke: contorno ?? "none",
    strokeWidth: contorno ? 0.75 : 0,
  }
}

/**
 * Las fusiones son solo dibujo: sin trazo invisible para el mouse ni eventos
 * de puntero, así que no reaccionan al pasar por encima.
 */
export const EmpalmeCampo = dia.Link.define(
  TIPO_EMPALME_CAMPO,
  {
    z: Z_EMPALME,
    router: ROUTER_NORMAL,
    connector: CONECTOR_ORTOGONAL,
    attrs: {
      root: { pointerEvents: "none" },
      brillo: {
        connection: true,
        stroke: COLOR_BASE,
        strokeWidth: ESTILO.grosorBrillo,
        strokeOpacity: ESTILO.opacidadBrillo,
        strokeLinejoin: "round",
        strokeLinecap: "round",
        fill: "none",
        pointerEvents: "none",
      },
      line: {
        connection: true,
        stroke: COLOR_BASE,
        strokeWidth: ESTILO.grosorLinea,
        strokeOpacity: ESTILO.opacidadLinea,
        strokeLinejoin: "round",
        strokeLinecap: "round",
        fill: "none",
        pointerEvents: "none",
        targetMarker: marcadorDestino(COLOR_BASE, null),
      },
      // Destello que recorre el enlace. Apagado hasta que una tarjeta lo enciende.
      flujo: {
        connection: true,
        stroke: "#e0f2fe",
        strokeWidth: 2.15,
        strokeOpacity: 0,
        strokeLinejoin: "round",
        strokeLinecap: "round",
        fill: "none",
        pointerEvents: "none",
      },
    },
  },
  {
    markup: [
      { tagName: "path", selector: "brillo" },
      { tagName: "path", selector: "line" },
      { tagName: "path", selector: "flujo" },
    ] satisfies dia.MarkupJSON,
  },
)

/** Brillo de un enlace en reposo. El hilo negro lo lleva gris para verse. */
function brilloBase(hex: string, tema: TemaLienzo) {
  const contorno = contornoHilo(hex, tema)
  return contorno
    ? {
        stroke: contorno,
        strokeWidth: ESTILO.grosorBrilloContorno,
        strokeOpacity: ESTILO.opacidadBrilloContorno,
      }
    : { stroke: hex, strokeWidth: ESTILO.grosorBrillo, strokeOpacity: ESTILO.opacidadBrillo }
}

function atributosDeEnlace(hex: string, tema: TemaLienzo): dia.Cell.Selectors {
  const contorno = contornoHilo(hex, tema)
  return {
    brillo: brilloBase(hex, tema),
    line: { stroke: hex, targetMarker: marcadorDestino(hex, contorno) },
  }
}

function aplicarEstilo(link: dia.Link, modo: ModoEnrutamiento): void {
  link.set("router", ROUTER_NORMAL)
  if (modo === "ortogonal") {
    link.vertices(verticesOrtogonales(link))
    link.set("connector", CONECTOR_ORTOGONAL)
    return
  }
  link.vertices([])
  link.set("connector", conectorCurvo(Number(link.get("separacionX")) || 0))
}

/** Aplica el modo de enrutamiento a todos los enlaces ya dibujados. */
export function aplicarEnrutamiento(graph: dia.Graph, modo: ModoEnrutamiento): void {
  for (const link of graph.getLinks()) aplicarEstilo(link, modo)
}

type ReposoFlujo = {
  lineaAncho: number
  brilloAncho: number
  brilloOpacidad: number
  lineaGuion: string | null
  brilloGuion: string | null
}

/** Grosor y punteado de reposo, para devolver el enlace tal cual al apagar la corriente. */
function recordarReposo(link: dia.Link): void {
  const guion = (selector: string) => {
    const valor = link.attr(`${selector}/strokeDasharray`)
    return typeof valor === "string" && valor.length > 0 && valor !== "none" ? valor : null
  }
  const reposo: ReposoFlujo = {
    lineaAncho: Number(link.attr("line/strokeWidth")) || ESTILO.grosorLinea,
    brilloAncho: Number(link.attr("brillo/strokeWidth")) || ESTILO.grosorBrillo,
    brilloOpacidad: Number(link.attr("brillo/strokeOpacity")) || ESTILO.opacidadBrillo,
    lineaGuion: guion("line"),
    brilloGuion: guion("brillo"),
  }
  link.set("reposoFlujo", reposo)
}

/**
 * El destello es claro sobre un hilo oscuro, como en el login, y oscuro sobre
 * un hilo claro (blanco, amarillo) para que no se pierda en ningún tema.
 */
function colorDelPulso(hex: string): string {
  const valor = /^#?([0-9a-f]{6})$/i.exec(hex.trim())?.[1]
  if (!valor) return "#e0f2fe"
  const canal = (inicio: number) => parseInt(valor.slice(inicio, inicio + 2), 16)
  const luma = (0.2126 * canal(0) + 0.7152 * canal(2) + 0.0722 * canal(4)) / 255
  return luma > 0.72 ? "#0f172a" : "#e0f2fe"
}

function ponerGuion(link: dia.Link, selector: "line" | "brillo", guion: string | null): void {
  if (guion) link.attr(`${selector}/strokeDasharray`, guion)
  else link.removeAttr(`${selector}/strokeDasharray`)
}

/**
 * Enciende la corriente en los tramos de `clave` y la apaga en el resto.
 * `null` deja todo el esquema en reposo. No mueve nodos ni cambia el router.
 */
export function aplicarFlujoCorriente(graph: dia.Graph, clave: string | null): void {
  for (const link of graph.getLinks()) {
    if (link.get("type") !== TIPO_EMPALME_CAMPO) continue
    const claves = link.get("clavesRuta")
    const activo = typeof clave === "string" && Array.isArray(claves) && claves.includes(clave)
    const reposo = link.get("reposoFlujo") as ReposoFlujo | undefined
    const lineaAncho = reposo?.lineaAncho ?? ESTILO.grosorLinea
    const brilloAncho = reposo?.brilloAncho ?? ESTILO.grosorBrillo
    const brilloOpacidad = reposo?.brilloOpacidad ?? ESTILO.opacidadBrillo

    if (activo) {
      const agrupado = lineaAncho >= 4
      link.attr({
        line: { strokeWidth: agrupado ? 6 : 3.1 },
        brillo: {
          strokeWidth: agrupado ? 16 : 11,
          strokeOpacity: 0.45,
          class: "gismart-flujo-brillo",
        },
        flujo: {
          stroke: colorDelPulso(String(link.get("colorHilo") ?? "")),
          strokeWidth: agrupado ? 3.2 : 2.15,
          strokeOpacity: 0.95,
          class: "gismart-flujo-corriente",
        },
      })
      ponerGuion(link, "line", null)
      ponerGuion(link, "brillo", null)
      continue
    }

    link.attr({
      line: { strokeWidth: lineaAncho },
      brillo: { strokeWidth: brilloAncho, strokeOpacity: brilloOpacidad },
      flujo: { strokeOpacity: 0 },
    })
    link.removeAttr("brillo/class")
    link.removeAttr("flujo/class")
    ponerGuion(link, "line", reposo?.lineaGuion ?? null)
    ponerGuion(link, "brillo", reposo?.brilloGuion ?? null)
  }
}

export const cellNamespaceCampo = {
  ...shapes,
  gismart: { Terminacion, Bandeja, Divisor, EmpalmeCampo },
}

const DISPOSICION = {
  origenX: 40,
  origenY: 28,
  /**
   * Límites del hueco entre dos columnas. Dentro de ellos el hueco es el que
   * piden los carriles: sin bandejas, las dos columnas de cables quedan tan
   * juntas como lo permiten sus fusiones y no queda un vacío en el centro.
   */
  separacionMinima: 220,
  separacionMaxima: 600,
  /** Entre cables (y entre bandejas o divisores) de una misma columna. */
  separacionFilas: 72,
} as const

/** Hueco entre dos columnas para que quepan `carriles` verticales paralelas. */
function separacionTramo(carriles: number): number {
  const necesario = 2 * CARRILES.margen + Math.max(0, carriles - 1) * CARRILES.espaciado
  return Math.min(DISPOSICION.separacionMaxima, Math.max(DISPOSICION.separacionMinima, necesario))
}

/**
 * Columnas en x de cada tipo de elemento, según haya bandejas o no. Cada
 * empalme pasa una vez por cada hueco, así que todos los huecos alojan tantos
 * carriles como empalmes haya.
 */
function anchoCentro(mufa: MufaCampoParseada): number {
  return mufa.conexionPorDivisor ? GEOMETRIA_DIVISOR.ancho : GEOMETRIA_BANDEJA.ancho
}

function columnas(mufa: MufaCampoParseada) {
  const separacion = separacionTramo(mufa.empalmes.length)
  const xEntrada = DISPOSICION.origenX
  const finEntrada = xEntrada + GEOMETRIA_TERMINACION.ancho

  if (mufa.conexionDirecta) {
    return { xEntrada, xCentro: null, xSalida: finEntrada + separacion }
  }
  const xCentro = finEntrada + separacion
  return {
    xEntrada,
    xCentro,
    xSalida: xCentro + anchoCentro(mufa) + separacion,
  }
}

/**
 * Hueco horizontal que recorre cada tramo, de puerto a puerto. Los puertos
 * están a una distancia fija del borde de su elemento, así que es el mismo
 * para todas las fusiones del tramo.
 */
function huecosDeTramo(mufa: MufaCampoParseada) {
  const { xEntrada, xCentro, xSalida } = columnas(mufa)
  const puertoEntrada = xEntrada + GEOMETRIA_TERMINACION.ancho - GEOMETRIA_TERMINACION.margenPuerto
  const puertoSalida = xSalida + GEOMETRIA_TERMINACION.margenPuerto
  const margenCentro = mufa.conexionPorDivisor ? GEOMETRIA_DIVISOR.margenPuerto : GEOMETRIA_BANDEJA.margenPuerto
  // Las salidas del divisor se anclan en su borde derecho (`ANCLA_SALIDA_DIVISOR`).
  const margenSalidaCentro = mufa.conexionPorDivisor ? 0 : GEOMETRIA_BANDEJA.margenPuerto

  if (xCentro === null) return { directo: puertoSalida - puertoEntrada, haciaCentro: 0, desdeCentro: 0 }
  return {
    directo: puertoSalida - puertoEntrada,
    haciaCentro: xCentro + margenCentro - puertoEntrada,
    desdeCentro: puertoSalida - (xCentro + anchoCentro(mufa) - margenSalidaCentro),
  }
}

function altoColumnaCables(cables: CableCampoParseado[]): number {
  const terminaciones = cables.map(cableATerminacion)
  const alto = terminaciones.reduce((total, item) => total + altoTerminacion(item), 0)
  return alto + Math.max(0, cables.length - 1) * DISPOSICION.separacionFilas
}

function altoColumnaCentro(mufa: MufaCampoParseada): number {
  const altos = mufa.conexionPorDivisor
    ? mufa.divisores.map((divisor) => altoDivisor(divisor))
    : mufa.bandejas.map((bandeja) => altoBandeja(bandeja))
  const alto = altos.reduce((total, item) => total + item, 0)
  return alto + Math.max(0, altos.length - 1) * DISPOSICION.separacionFilas
}

/** Traduce un cable de campo al modelo genérico que dibuja `crearTerminacion`. */
function cableATerminacion(cable: CableCampoParseado): TerminacionParseada {
  const lado = cable.rol === "entrada" ? "izquierda" : "derecha"
  return {
    id: cable.id,
    etiqueta: cable.codigo,
    rol: cable.rol,
    lado,
    tipo: "cable",
    grupos: cable.buffers.map((buffer) => {
      const filaLibre = buffer.hilos.find((hilo) => hilo.grupoLibreId && !hilo.controlGrupo)
      return {
      numero: buffer.numero,
      color: buffer.color,
      etiqueta: filaLibre?.etiquetaBloque ?? undefined,
      apagado: Boolean(filaLibre),
      totalHilos: buffer.hilos.reduce((total, hilo) => total + (hilo.controlGrupo ? 0 : hilo.cantidadHilos), 0),
      puntos: buffer.hilos.map((hilo) => ({
        portId: hilo.portId,
        terminacionId: cable.id,
        terminacionEtiqueta: cable.codigo,
        rol: cable.rol,
        lado,
        grupo: buffer.numero,
        punto: hilo.numero,
        color: hilo.color,
        etiqueta: hilo.etiquetaBloque ?? undefined,
        presentacion: hilo.controlGrupo
          ? ("control" as const)
          : hilo.tipoPuerto === "BUFFER"
            ? ("bloque" as const)
            : hilo.tipoPuerto === "LIBRE"
              ? ("libre" as const)
              : ("hilo" as const),
        cantidadHilos: hilo.cantidadHilos,
        grupoId: hilo.grupoId ?? undefined,
        grupoLibreId: hilo.grupoLibreId ?? undefined,
      })),
    }}),
    totalPuntos: cable.totalHilos,
  }
}

type Posiciones = Map<string, { x: number; y: number }>

/**
 * Franja vertical (absoluta) que ocupan los buffers unidos por fusiones
 * directas, en los dos lados. Sus líneas cruzan la columna del centro en
 * algún punto de esa franja: en ortogonal, el tramo horizontal llega al hilo
 * de salida atravesándola; en curvo, la curva la cruza en diagonal.
 */
function franjaDeFusionesDirectas(mufa: MufaCampoParseada, posiciones: Posiciones) {
  let tope = Infinity
  let fondo = -Infinity
  for (const empalme of mufa.empalmes) {
    if (empalme.via !== "directo") continue
    for (const hilo of [empalme.origen, empalme.destino]) {
      const cable = mufa.cables.find((item) => item.id === hilo.cableId)
      const en = posiciones.get(hilo.cableId)
      const indice = cable?.buffers.findIndex((buffer) => buffer.numero === hilo.buffer) ?? -1
      if (!cable || !en || indice < 0) continue
      const terminacion = cableATerminacion(cable)
      const indicePunto = cable.buffers[indice].hilos.findIndex((item) => item.portId === hilo.portId)
      if (indicePunto < 0) continue
      const centro = en.y + centroPunto(terminacion, indice, indicePunto)
      const medio = altoFilaPunto(terminacion.grupos[indice].puntos[indicePunto]) / 2
      tope = Math.min(tope, centro - medio)
      fondo = Math.max(fondo, centro + medio)
    }
  }
  return Number.isFinite(tope) ? { tope, fondo } : null
}

export function calcularPosicionesCampo(mufa: MufaCampoParseada): Posiciones {
  const posiciones: Posiciones = new Map()
  const { xEntrada, xCentro, xSalida } = columnas(mufa)
  const conDirectas =
    mufa.conexionPorDivisor && mufa.empalmes.some((empalme) => empalme.via === "directo")
  const altoCables = Math.max(altoColumnaCables(mufa.entradas), altoColumnaCables(mufa.salidas))
  // Si los divisores pueden tener que bajar, los cables no se centran contra
  // ellos: su posición fija la franja de las fusiones directas.
  const altoContenido = conDirectas ? altoCables : Math.max(altoCables, altoColumnaCentro(mufa))

  type Pieza = { id: string; alto: number }
  const altoPila = (piezas: Pieza[]) =>
    piezas.reduce((total, item) => total + item.alto, 0) +
    Math.max(0, piezas.length - 1) * DISPOSICION.separacionFilas
  const apilar = (piezas: Pieza[], x: number, desde: number) => {
    let y = desde
    for (const item of piezas) {
      posiciones.set(item.id, { x, y })
      y += item.alto + DISPOSICION.separacionFilas
    }
  }
  // Cada columna se centra en vertical contra la más alta.
  const centrada = (piezas: Pieza[]) => DISPOSICION.origenY + (altoContenido - altoPila(piezas)) / 2

  const deCables = (cables: CableCampoParseado[]) =>
    cables.map((cable) => ({ id: cable.id, alto: altoTerminacion(cableATerminacion(cable)) }))

  const entradas = deCables(mufa.entradas)
  const salidas = deCables(mufa.salidas)
  apilar(entradas, xEntrada, centrada(entradas))
  apilar(salidas, xSalida, centrada(salidas))

  if (xCentro !== null) {
    const piezas = mufa.conexionPorDivisor
      ? mufa.divisores.map((divisor) => ({ id: divisor.id, alto: altoDivisor(divisor) }))
      : mufa.bandejas.map((bandeja) => ({ id: bandeja.id, alto: altoBandeja(bandeja) }))
    let desde = centrada(piezas)

    // Ninguna fusión directa debe pasar por encima o por detrás de un divisor:
    // si la columna invade la franja de esas fusiones, baja entera debajo de ella.
    const franja = conDirectas ? franjaDeFusionesDirectas(mufa, posiciones) : null
    if (franja && desde < franja.fondo && desde + altoPila(piezas) > franja.tope) {
      desde = franja.fondo + DISPOSICION.separacionFilas
    }
    apilar(piezas, xCentro, desde)
  }

  return posiciones
}

type ExtremoEnlace = { id: string; port: string } & Partial<typeof ANCLA_SALIDA_DIVISOR>

type Tramo = "directo" | "entrada-bandeja" | "bandeja-salida" | "entrada-divisor" | "divisor-salida"

/** Centro absoluto de un puerto, para conocer la altura de cada extremo. */
function centroPuerto(graph: dia.Graph, extremo: ExtremoEnlace): dia.Point | null {
  const celda = graph.getCell(extremo.id)
  if (!celda?.isElement()) return null
  const grupo = celda.getPort(extremo.port)?.group
  if (!grupo) return null
  const relativo = celda.getPortsPositions(grupo)[extremo.port]
  if (!relativo) return null
  const { x, y } = celda.position()
  return { x: x + relativo.x, y: y + relativo.y }
}

function crearSegmento(
  graph: dia.Graph,
  source: ExtremoEnlace,
  target: ExtremoEnlace,
  hex: string,
  separacionX: number,
  tema: TemaLienzo,
  tramo: Tramo,
  meta: Record<string, unknown>,
): dia.Link {
  const link = new EmpalmeCampo({
    source,
    target,
    ...meta,
    tramo,
    separacionX,
    colorHilo: hex,
    yOrigen: centroPuerto(graph, source)?.y,
    yDestino: centroPuerto(graph, target)?.y,
    attrs: atributosDeEnlace(hex, tema),
  })
  // Las líneas que pasan por un divisor van punteadas, como en el plano de
  // la cubierta: se leen aparte de una fusión directa.
  if (tramo === "entrada-divisor" || tramo === "divisor-salida") {
    link.attr({
      line: { strokeDasharray: "5 3" },
      brillo: { strokeDasharray: "5 3" },
    })
  }
  link.addTo(graph)
  recordarReposo(link)
  return link
}

/** Trazo grueso y badge `12h` para un paso que representa varios hilos. */
function marcarAgrupado(link: dia.Link, cantidad: number, hex: string, tema: TemaLienzo): void {
  link.attr({
    line: { strokeWidth: 4.5 },
    brillo: { strokeWidth: 10, strokeOpacity: 0.28 },
  })
  link.appendLabel({
    markup: [
      { tagName: "rect", selector: "body" },
      { tagName: "text", selector: "label" },
    ],
    attrs: {
      label: {
        text: `${cantidad}h`,
        fill: tema.texto,
        fontSize: 10,
        fontFamily: tema.fuenteMono,
        fontWeight: 700,
        textAnchor: "middle",
        textVerticalAnchor: "middle",
        pointerEvents: "none",
      },
      body: {
        ref: "label",
        refWidth: 12,
        refHeight: 8,
        refX: -6,
        refY: -4,
        rx: 8,
        ry: 8,
        fill: tema.superficie,
        stroke: hex,
        strokeWidth: 1,
        pointerEvents: "none",
      },
    },
    position: { distance: 0.5 },
  })
  recordarReposo(link)
}

/**
 * Con bandeja, cada empalme se dibuja en dos tramos: cable de entrada → slot
 * de la bandeja → cable de salida. Así la bandeja queda como contenedor visual
 * intermedio.
 */
function dibujarEmpalmeEnBandeja(
  graph: dia.Graph,
  empalme: EmpalmeEnBandeja,
  huecos: ReturnType<typeof huecosDeTramo>,
  tema: TemaLienzo,
  empalmes: EmpalmeCampoParseado[],
): void {
  const hex = empalme.origen.color.hex
  const meta = {
    bandejaId: empalme.bandejaId,
    slot: empalme.slot,
    clavesRuta: clavesRutaDeEmpalme(empalme, empalmes),
  }
  crearSegmento(
    graph,
    { id: empalme.origen.cableId, port: empalme.origen.portId },
    { id: empalme.bandejaId, port: empalme.portIdEntrada },
    hex,
    huecos.haciaCentro,
    tema,
    "entrada-bandeja",
    meta,
  )
  crearSegmento(
    graph,
    { id: empalme.bandejaId, port: empalme.portIdSalida },
    { id: empalme.destino.cableId, port: empalme.destino.portId },
    hex,
    huecos.desdeCentro,
    tema,
    "bandeja-salida",
    meta,
  )
}

/** Un tramo entre un hilo y el puerto izquierdo o derecho del divisor. */
function dibujarEmpalmeEnDivisor(
  graph: dia.Graph,
  empalme: EmpalmeEnDivisor,
  huecos: ReturnType<typeof huecosDeTramo>,
  tema: TemaLienzo,
  empalmes: EmpalmeCampoParseado[],
): void {
  const hilo = { id: empalme.hilo.cableId, port: empalme.hilo.portId }
  const entrada = empalme.lado === "entrada"
  const puerto: ExtremoEnlace = entrada
    ? { id: empalme.divisorId, port: empalme.puertoId }
    : { id: empalme.divisorId, port: empalme.puertoId, ...ANCLA_SALIDA_DIVISOR }
  const link = crearSegmento(
    graph,
    entrada ? hilo : puerto,
    entrada ? puerto : hilo,
    empalme.hilo.color.hex,
    entrada ? huecos.haciaCentro : huecos.desdeCentro,
    tema,
    entrada ? "entrada-divisor" : "divisor-salida",
    {
      divisorId: empalme.divisorId,
      numeroPuerto: empalme.numeroPuerto,
      lado: empalme.lado,
      clavesRuta: clavesRutaDeEmpalme(empalme, empalmes),
    },
  )
  if (empalme.hilo.tipoPuerto === "BUFFER") marcarAgrupado(link, empalme.hilo.cantidadHilos, empalme.hilo.color.hex, tema)
}

/** Sin bandeja, la fusión va en un solo tramo de hilo a hilo. */
function dibujarEmpalmeDirecto(
  graph: dia.Graph,
  empalme: EmpalmeDirecto,
  huecos: ReturnType<typeof huecosDeTramo>,
  tema: TemaLienzo,
  empalmes: EmpalmeCampoParseado[],
): void {
  const link = crearSegmento(
    graph,
    { id: empalme.origen.cableId, port: empalme.origen.portId },
    { id: empalme.destino.cableId, port: empalme.destino.portId },
    empalme.origen.color.hex,
    huecos.directo,
    tema,
    "directo",
    { numero: empalme.numero, clavesRuta: clavesRutaDeEmpalme(empalme, empalmes) },
  )
  if (empalme.agrupado) marcarAgrupado(link, empalme.cantidadHilos, empalme.origen.color.hex, tema)
}

/**
 * Reparte un carril vertical a cada enlace de un hueco, entre `xInicio` y
 * `xFin` (los bordes de las tarjetas que lo limitan).
 *
 * El orden evita cruces entre fusiones que van en el mismo sentido: de las que
 * bajan, la que sale más abajo dobla antes (más a la izquierda), así su tramo
 * horizontal no atraviesa la vertical de las que salen más arriba; de las que
 * suben, al revés. Las que van rectas no necesitan carril.
 */
function asignarCarriles(enlaces: dia.Link[], xInicio: number, xFin: number): void {
  const altura = (link: dia.Link, clave: "yOrigen" | "yDestino") => Number(link.get(clave))
  const desnivel = (link: dia.Link) => altura(link, "yDestino") - altura(link, "yOrigen")

  const bajan = enlaces
    .filter((link) => desnivel(link) >= 0.5)
    .sort((a, b) => altura(b, "yOrigen") - altura(a, "yOrigen"))
  const suben = enlaces
    .filter((link) => desnivel(link) <= -0.5)
    .sort((a, b) => altura(a, "yOrigen") - altura(b, "yOrigen"))
  const ordenados = [...bajan, ...suben]

  const disponible = Math.max(0, xFin - xInicio - 2 * CARRILES.margen)
  const paso =
    ordenados.length > 1
      ? Math.max(
          CARRILES.espaciadoMinimo,
          Math.min(CARRILES.espaciado, disponible / (ordenados.length - 1)),
        )
      : 0
  const primero = (xInicio + xFin) / 2 - (paso * (ordenados.length - 1)) / 2

  ordenados.forEach((link, indice) => link.set("carrilX", primero + indice * paso))
}

/** Etiqueta técnica del hilo de origen de una fusión: `[SRC::Buffer 1-Hilo 4]`. */
export function etiquetaOrigen(hilo: HiloCampoParseado): string {
  return `[SRC::Buffer ${hilo.buffer}-Hilo ${hilo.numero}]`
}

/** Etiquetas de trazabilidad de los hilos de salida, por puerto. */
function trazasDeSalida(mufa: MufaCampoParseada): Map<string, TrazaPunto> {
  const entradaDeDivisor = new Map<string, HiloCampoParseado>()
  for (const empalme of mufa.empalmes) {
    if (empalme.via === "divisor" && empalme.lado === "entrada" && !entradaDeDivisor.has(empalme.divisorId)) {
      entradaDeDivisor.set(empalme.divisorId, empalme.hilo)
    }
  }

  const trazas = new Map<string, TrazaPunto>()
  for (const empalme of mufa.empalmes) {
    if (empalme.via === "divisor") {
      if (empalme.lado !== "salida") continue
      const fuente = entradaDeDivisor.get(empalme.divisorId)
      trazas.set(
        empalme.hilo.portId,
        fuente
          ? {
              etiqueta: etiquetaOrigen(fuente),
              detalle: `origen ${fuente.cableCodigo} · Buffer ${fuente.buffer} · Hilo ${fuente.numero} · Divisor ${empalme.numeroDivisor} puerto ${empalme.numeroPuerto}`,
            }
          : {
              etiqueta: `[SRC::Divisor ${empalme.numeroDivisor}-Puerto ${empalme.numeroPuerto}]`,
              detalle: `salida ${empalme.numeroPuerto} del divisor ${empalme.numeroDivisor}`,
            },
      )
      continue
    }
    trazas.set(empalme.destino.portId, {
      etiqueta: etiquetaOrigen(empalme.origen),
      detalle: `origen ${empalme.origen.cableCodigo} · Buffer ${empalme.origen.buffer} · Hilo ${empalme.origen.numero}`,
    })
  }
  return trazas
}

/**
 * Dibuja el escenario completo a partir del JSON de campo. Es de solo lectura:
 * la estructura y los empalmes vienen del backend.
 */
export function cargarEscenarioCampo(
  graph: dia.Graph,
  mufa: MufaCampoParseada,
  modo: ModoEnrutamiento = "ortogonal",
  tema: TemaLienzo = TEMA_CLARO,
): void {
  graph.clear()

  const vocab = vocabulario("mufa")
  const posiciones = calcularPosicionesCampo(mufa)
  const huecos = huecosDeTramo(mufa)
  const { xEntrada, xCentro, xSalida } = columnas(mufa)
  const trazas = trazasDeSalida(mufa)

  for (const cable of mufa.cables) {
    const terminacion = cableATerminacion(cable)
    const en = posiciones.get(cable.id) ?? { x: DISPOSICION.origenX, y: DISPOSICION.origenY }
    const trazasCable = cable.rol === "salida" ? trazas : undefined
    crearTerminacion(terminacion, vocab, en, tema, trazasCable).addTo(graph)
  }

  for (const bandeja of mufa.bandejas) {
    const en = posiciones.get(bandeja.id) ?? { x: xCentro ?? 0, y: DISPOSICION.origenY }
    crearBandeja(bandeja, en, tema).addTo(graph)
  }

  for (const divisor of mufa.divisores) {
    const en = posiciones.get(divisor.id) ?? { x: xCentro ?? 0, y: DISPOSICION.origenY }
    crearDivisor(divisor, en, tema).addTo(graph)
  }

  for (const empalme of mufa.empalmes) {
    if (empalme.via === "directo") dibujarEmpalmeDirecto(graph, empalme, huecos, tema, mufa.empalmes)
    else if (empalme.via === "divisor") dibujarEmpalmeEnDivisor(graph, empalme, huecos, tema, mufa.empalmes)
    else dibujarEmpalmeEnBandeja(graph, empalme, huecos, tema, mufa.empalmes)
  }

  // Los carriles se reparten con todos los enlaces de cada hueco ya creados.
  // No se usa el router `manhattan`: con muchas fusiones las amontona en la
  // misma vertical. Cada enlace lleva su propio carril.
  const finEntrada = xEntrada + GEOMETRIA_TERMINACION.ancho
  const porTramo = (...tramos: Tramo[]) =>
    graph.getLinks().filter((link) => tramos.includes(link.get("tramo") as Tramo))
  if (xCentro === null) {
    asignarCarriles(porTramo("directo"), finEntrada, xSalida)
  } else {
    // Las fusiones de hilo a hilo bajan en el primer hueco, repartidas junto
    // con las que van al centro: si se repartieran aparte, compartirían
    // verticales con ellas.
    asignarCarriles(porTramo("entrada-bandeja", "entrada-divisor", "directo"), finEntrada, xCentro)
    asignarCarriles(
      porTramo("bandeja-salida", "divisor-salida"),
      xCentro + anchoCentro(mufa),
      xSalida,
    )
  }

  for (const link of graph.getLinks()) aplicarEstilo(link, modo)
}
