import { fiberColor } from "./fiber-colors"
import type { FiberColor } from "./fiber-colors"
import type {
  BufferCampoParseado,
  BufferLibreGuardado,
  CableCampoParseado,
  EmpalmeCampoParseado,
  EmpalmeDirecto,
  HiloCampoParseado,
  MiembroGrupoDirecto,
  MufaCampoParseada,
} from "./mufa-field-data"

/**
 * Colapsa solo las fusiones directas de un buffer a otro buffer. Una ruta que
 * toca un divisor no entra en el grupo. Los hilos del bloque quedan en
 * `miembros` para poder volver a abrirlos.
 *
 * Un buffer entero que va al mismo destino es un bloque (`Buffer 3 · Hilos
 * 25–36 (12h)`). Si parte del buffer va a un divisor, solo se colapsan los
 * tramos directos consecutivos (`B2 · Hilos 15–24 (10h)`).
 */

function etiquetaDeBloque(
  buffer: number,
  inicio: number,
  fin: number,
  cantidad: number,
  completo: boolean,
): string {
  const rango = inicio === fin ? `Hilo ${inicio}` : `Hilos ${inicio}–${fin}`
  const nombre = completo ? `Buffer ${buffer}` : `B${buffer}`
  return `${nombre} · ${rango} (${cantidad}h)`
}

function esDirectoDeHilo(empalme: EmpalmeCampoParseado): empalme is EmpalmeDirecto {
  return (
    empalme.via === "directo" &&
    !empalme.agrupado &&
    empalme.origen.tipoPuerto === "HILO" &&
    empalme.destino.tipoPuerto === "HILO"
  )
}

function continúa(anterior: EmpalmeDirecto, actual: EmpalmeDirecto): boolean {
  return (
    actual.origen.numero - anterior.origen.numero === 1 &&
    actual.destino.numero - anterior.destino.numero === 1
  )
}

function clavePar(empalme: EmpalmeDirecto): string {
  return `${empalme.origen.cableId}|${empalme.origen.buffer}|${empalme.destino.cableId}|${empalme.destino.buffer}`
}

function idGrupo(empalme: EmpalmeDirecto, finOrigen: number): string {
  return [
    empalme.origen.cableId,
    empalme.origen.buffer,
    empalme.origen.numero,
    finOrigen,
    empalme.destino.cableId,
    empalme.destino.buffer,
  ].join(":")
}

function colorDeBuffer(
  cables: CableCampoParseado[],
  cableId: string,
  buffer: number,
  respaldo: FiberColor,
): FiberColor {
  const cable = cables.find((item) => item.id === cableId)
  return cable?.buffers.find((item) => item.numero === buffer)?.color ?? respaldo
}

function hilosDelBuffer(cables: CableCampoParseado[], cableId: string, buffer: number): HiloCampoParseado[] {
  const cable = cables.find((item) => item.id === cableId)
  return cable?.buffers.find((item) => item.numero === buffer)?.hilos ?? []
}

type BloqueListo = {
  grupoId: string
  origen: HiloCampoParseado
  destino: HiloCampoParseado
  empalme: EmpalmeDirecto
  portIds: Set<string>
}

function miembrosDe(run: EmpalmeDirecto[]): MiembroGrupoDirecto[] {
  return run.map((empalme) => ({
    numeroOrigen: empalme.origen.numero,
    numeroDestino: empalme.destino.numero,
    colorOrigen: empalme.origen.color,
    colorDestino: empalme.destino.color,
    atenuacion: empalme.atenuacion,
    tipoEmpalme: empalme.tipoEmpalme,
  }))
}

function bloqueDe(
  muestra: HiloCampoParseado,
  grupoId: string,
  etiqueta: string,
  cantidad: number,
  miembros: MiembroGrupoDirecto[],
  lado: "origen" | "destino",
  color: FiberColor,
): HiloCampoParseado {
  const portId = `grupo:${grupoId}:${lado}`
  return {
    ...muestra,
    hiloId: portId,
    portId,
    tipoPuerto: "BUFFER",
    etiquetaBloque: etiqueta,
    cantidadHilos: cantidad,
    grupoId,
    miembros,
    ladoGrupo: lado,
    controlGrupo: false,
    color,
  }
}

function armarCorridas(directos: EmpalmeDirecto[], cables: CableCampoParseado[]): BloqueListo[] {
  const porPar = new Map<string, EmpalmeDirecto[]>()
  for (const empalme of directos) {
    const lista = porPar.get(clavePar(empalme)) ?? []
    lista.push(empalme)
    porPar.set(clavePar(empalme), lista)
  }

  const bloques: BloqueListo[] = []
  for (const lista of porPar.values()) {
    const ordenados = [...lista].sort((a, b) => a.origen.numero - b.origen.numero)
    let corrida: EmpalmeDirecto[] = []
    const cerrar = () => {
      if (corrida.length < 2) {
        corrida = []
        return
      }
      const primero = corrida[0]
      const ultimo = corrida[corrida.length - 1]
      const grupoId = idGrupo(primero, ultimo.origen.numero)
      const miembros = miembrosDe(corrida)
      const cantidad = corrida.length
      const origenCompleto = cantidad === hilosDelBuffer(cables, primero.origen.cableId, primero.origen.buffer).length
      const destinoCompleto = cantidad === hilosDelBuffer(cables, primero.destino.cableId, primero.destino.buffer).length
      const atenuacion = corrida.every((item) => item.atenuacion === primero.atenuacion)
        ? primero.atenuacion
        : corrida.reduce((total, item) => total + item.atenuacion, 0) / cantidad
      const origen = bloqueDe(
        primero.origen,
        grupoId,
        etiquetaDeBloque(primero.origen.buffer, primero.origen.numero, ultimo.origen.numero, cantidad, origenCompleto),
        cantidad,
        miembros,
        "origen",
        colorDeBuffer(cables, primero.origen.cableId, primero.origen.buffer, primero.origen.color),
      )
      const destino = bloqueDe(
        primero.destino,
        grupoId,
        etiquetaDeBloque(primero.destino.buffer, primero.destino.numero, ultimo.destino.numero, cantidad, destinoCompleto),
        cantidad,
        miembros,
        "destino",
        colorDeBuffer(cables, primero.destino.cableId, primero.destino.buffer, primero.destino.color),
      )
      bloques.push({
        grupoId,
        origen,
        destino,
        portIds: new Set(corrida.flatMap((item) => [item.origen.portId, item.destino.portId])),
        empalme: {
          via: "directo",
          numero: primero.numero,
          tipoEmpalme: primero.tipoEmpalme,
          atenuacion,
          origen,
          destino,
          agrupado: true,
          cantidadHilos: cantidad,
          grupoId,
          miembros,
        },
      })
      corrida = []
    }

    for (const empalme of ordenados) {
      const anterior = corrida[corrida.length - 1]
      if (anterior && !continúa(anterior, empalme)) cerrar()
      corrida.push(empalme)
    }
    cerrar()
  }
  return bloques
}

/** Un bloque que el JSON ya trae agrupado conserva sus hilos para poder abrirlo. */
function anotarBloquesYaAgrupados(empalmes: EmpalmeDirecto[]): EmpalmeDirecto[] {
  return empalmes.map((empalme) => {
    if (empalme.miembros && empalme.miembros.length > 0) return empalme
    const origen = empalme.origen
    const destino = empalme.destino
    const ambosBloques = origen.tipoPuerto === "BUFFER" && destino.tipoPuerto === "BUFFER"
    const cantidad = Math.max(origen.cantidadHilos, destino.cantidadHilos, empalme.cantidadHilos)
    if ((!ambosBloques && !empalme.agrupado) || cantidad < 2) return empalme
    const grupoId = empalme.grupoId || idGrupo(empalme, origen.numero + cantidad - 1)
    const miembros: MiembroGrupoDirecto[] = Array.from({ length: cantidad }, (_, indice) => ({
      numeroOrigen: origen.numero + indice,
      numeroDestino: destino.numero + indice,
      colorOrigen: fiberColor(origen.numero + indice),
      colorDestino: fiberColor(destino.numero + indice),
      atenuacion: empalme.atenuacion,
      tipoEmpalme: empalme.tipoEmpalme,
    }))
    const marcar = (hilo: HiloCampoParseado, lado: "origen" | "destino"): HiloCampoParseado => ({
      ...hilo,
      grupoId,
      miembros,
      ladoGrupo: lado,
      cantidadHilos: cantidad,
      tipoPuerto: "BUFFER",
      controlGrupo: false,
    })
    return {
      ...empalme,
      agrupado: true,
      cantidadHilos: cantidad,
      grupoId,
      miembros,
      origen: marcar(origen, "origen"),
      destino: marcar(destino, "destino"),
    }
  })
}

function sustituirHilos(cables: CableCampoParseado[], bloques: BloqueListo[]): CableCampoParseado[] {
  if (bloques.length === 0) return cables
  return cables.map((cable) => ({
    ...cable,
    buffers: cable.buffers.map((buffer) => {
      const vistos = new Set<string>()
      const hilos: HiloCampoParseado[] = []
      for (const hilo of [...buffer.hilos].sort((a, b) => a.numero - b.numero)) {
        const bloque = bloques.find((item) => item.portIds.has(hilo.portId))
        if (!bloque) {
          hilos.push(hilo)
          continue
        }
        if (vistos.has(bloque.grupoId)) continue
        vistos.add(bloque.grupoId)
        const delOrigen = hilo.cableId === bloque.origen.cableId && hilo.buffer === bloque.origen.buffer
        hilos.push(delOrigen ? bloque.origen : bloque.destino)
      }
      return { ...buffer, hilos }
    }),
  }))
}

function porPosicion(a: EmpalmeDirecto, b: EmpalmeDirecto): number {
  return a.origen.buffer - b.origen.buffer || a.origen.numero - b.origen.numero || a.numero - b.numero
}

/** Devuelve la cubierta con los tramos directos consecutivos ya colapsados. */
export function colapsarDirectos(mufa: MufaCampoParseada): MufaCampoParseada {
  const directos = mufa.empalmes.filter((empalme): empalme is EmpalmeDirecto => empalme.via === "directo")
  const resto = mufa.empalmes.filter((empalme) => empalme.via !== "directo")
  const sueltos = directos.filter(esDirectoDeHilo)
  const previos = directos.filter((empalme) => !esDirectoDeHilo(empalme))
  const yaGrupos = anotarBloquesYaAgrupados(previos)
  const bloques = armarCorridas(sueltos, mufa.cables)
  const sinCambios = bloques.length === 0 && yaGrupos.every((empalme, indice) => empalme === previos[indice])
  if (sinCambios) return colapsarLibres(mufa)

  const consumidos = new Set(bloques.flatMap((bloque) => [...bloque.portIds]))
  const sueltosQueQuedan = sueltos.filter(
    (empalme) => !consumidos.has(empalme.origen.portId) && !consumidos.has(empalme.destino.portId),
  )
  const cables = sustituirHilos(mufa.cables, bloques).map((cable) => ({
    ...cable,
    buffers: cable.buffers.map((buffer) => ({
      ...buffer,
      hilos: buffer.hilos.map((hilo) => {
        const empalme = yaGrupos.find(
          (item) => item.origen.portId === hilo.portId || item.destino.portId === hilo.portId,
        )
        if (!empalme) return hilo
        return empalme.origen.portId === hilo.portId ? empalme.origen : empalme.destino
      }),
    })),
  }))
  const directosFinales = [...yaGrupos, ...sueltosQueQuedan, ...bloques.map((bloque) => bloque.empalme)].sort(porPosicion)

  return colapsarLibres({
    ...mufa,
    cables,
    entradas: cables.filter((cable) => cable.rol === "entrada"),
    salidas: cables.filter((cable) => cable.rol === "salida"),
    empalmes: [...resto, ...directosFinales],
  })
}

function fibraDe(
  hilo: HiloCampoParseado,
  numero: number,
  color: FiberColor,
  lado: "o" | "d",
): HiloCampoParseado {
  const portId = `${hilo.grupoId}:${lado}:${numero}`
  return {
    ...hilo,
    hiloId: portId,
    portId,
    numero,
    color,
    tipoPuerto: "HILO",
    etiquetaBloque: null,
    cantidadHilos: 1,
    miembros: null,
    controlGrupo: false,
    grupoId: hilo.grupoId,
  }
}

function abrirHilo(hilo: HiloCampoParseado): HiloCampoParseado[] {
  if (!hilo.grupoId || !hilo.miembros || hilo.miembros.length === 0) return [hilo]
  const lado = hilo.ladoGrupo === "destino" ? "d" : "o"
  const control: HiloCampoParseado = {
    ...hilo,
    hiloId: `${hilo.grupoId}:control:${hilo.cableId}:${lado}`,
    portId: `${hilo.grupoId}:control:${hilo.cableId}:${lado}`,
    tipoPuerto: "BUFFER",
    controlGrupo: true,
    cantidadHilos: hilo.miembros.length,
  }
  const fibras = hilo.miembros.map((miembro) =>
    fibraDe(
      hilo,
      lado === "o" ? miembro.numeroOrigen : miembro.numeroDestino,
      lado === "o" ? miembro.colorOrigen : miembro.colorDestino,
      lado,
    ),
  )
  return [control, ...fibras]
}

function abrirEmpalme(empalme: EmpalmeDirecto): EmpalmeDirecto[] {
  if (!empalme.grupoId || !empalme.miembros) return [empalme]
  return empalme.miembros.map((miembro, indice) => ({
    via: "directo",
    numero: empalme.numero * 1000 + indice + 1,
    tipoEmpalme: miembro.tipoEmpalme,
    atenuacion: miembro.atenuacion,
    origen: fibraDe(empalme.origen, miembro.numeroOrigen, miembro.colorOrigen, "o"),
    destino: fibraDe(empalme.destino, miembro.numeroDestino, miembro.colorDestino, "d"),
    agrupado: false,
    cantidadHilos: 1,
    grupoId: empalme.grupoId,
    miembros: null,
  }))
}

/**
 * Vista del esquema según los grupos abiertos. La cubierta de entrada es la
 * colapsada; aquí solo se despliegan los ids pedidos.
 */
export function proyectarGrupos(
  mufa: MufaCampoParseada,
  expandidos: ReadonlySet<string>,
  libresAbiertos: ReadonlySet<string> = new Set(),
): MufaCampoParseada {
  if (expandidos.size === 0 && libresAbiertos.size === 0) return mufa
  const cables = mufa.cables.map((cable) => ({
    ...cable,
    buffers: expandirLibres(cable.buffers, libresAbiertos).map((buffer) => ({
      ...buffer,
      hilos: buffer.hilos.flatMap((hilo) => (hilo.grupoId && expandidos.has(hilo.grupoId) ? abrirHilo(hilo) : [hilo])),
    })),
  }))
  const empalmes = mufa.empalmes.flatMap((empalme) =>
    empalme.via === "directo" && empalme.grupoId && expandidos.has(empalme.grupoId) ? abrirEmpalme(empalme) : [empalme],
  )
  return {
    ...mufa,
    cables,
    entradas: cables.filter((cable) => cable.rol === "entrada"),
    salidas: cables.filter((cable) => cable.rol === "salida"),
    empalmes,
  }
}

const COLOR_LIBRE: FiberColor = { order: 0, name: "Libre", hex: "#64748b" }

function puertosUsados(mufa: MufaCampoParseada): Set<string> {
  const ids = new Set<string>()
  const marcar = (hilo: HiloCampoParseado | undefined) => {
    if (!hilo) return
    ids.add(hilo.portId)
    ids.add(String(hilo.hiloId))
  }
  for (const empalme of mufa.empalmes) {
    if (empalme.via === "divisor") marcar(empalme.hilo)
    else {
      marcar(empalme.origen)
      marcar(empalme.destino)
    }
  }
  return ids
}

function hiloConectado(hilo: HiloCampoParseado, usados: Set<string>): boolean {
  return usados.has(hilo.portId) || usados.has(String(hilo.hiloId))
}

function totalHilos(hilos: HiloCampoParseado[]): number {
  return hilos.reduce((total, hilo) => total + (hilo.cantidadHilos > 0 ? hilo.cantidadHilos : 1), 0)
}

function etiquetaLibre(inicio: number, fin: number, cantidad: number): string {
  const nombre = inicio === fin ? `Buffer ${inicio}` : `Buffers ${inicio}–${fin}`
  return `${nombre} · Sin conexión (${cantidad}h)`
}

/**
 * Dentro de un buffer que sí tiene conexiones, los hilos libres consecutivos
 * quedan en una fila informativa. No se abre: no es un rango de buffers.
 */
function compactarSueltos(
  hilos: HiloCampoParseado[],
  usados: Set<string>,
): { hilos: HiloCampoParseado[]; cambio: boolean } {
  const ordenados = [...hilos].sort((a, b) => a.numero - b.numero)
  const salida: HiloCampoParseado[] = []
  let corrida: HiloCampoParseado[] = []
  let cambio = false
  const cerrar = () => {
    if (corrida.length >= 2) {
      const primero = corrida[0]
      const ultimo = corrida[corrida.length - 1]
      const fin = ultimo.numero + Math.max(ultimo.cantidadHilos, 1) - 1
      const cantidad = totalHilos(corrida)
      salida.push({
        ...primero,
        hiloId: `libre-sueltos:${primero.cableId}:${primero.buffer}:${primero.numero}`,
        portId: `libre-sueltos:${primero.cableId}:${primero.buffer}:${primero.numero}`,
        tipoPuerto: "LIBRE",
        etiquetaBloque: `Hilos ${primero.numero}–${fin} libres`,
        cantidadHilos: cantidad,
        color: COLOR_LIBRE,
        grupoId: null,
        miembros: null,
        grupoLibreId: null,
        buffersLibres: null,
        controlGrupo: false,
      })
      cambio = true
    } else {
      salida.push(...corrida)
    }
    corrida = []
  }
  for (const hilo of ordenados) {
    if (hiloConectado(hilo, usados) || hilo.tipoPuerto === "BUFFER") {
      cerrar()
      salida.push(hilo)
      continue
    }
    const anterior = corrida[corrida.length - 1]
    const finAnterior = anterior ? anterior.numero + Math.max(anterior.cantidadHilos, 1) - 1 : 0
    if (anterior && hilo.numero !== finAnterior + 1) cerrar()
    corrida.push(hilo)
  }
  cerrar()
  return { hilos: cambio ? salida : hilos, cambio }
}

function bloqueLibre(cableId: string, corrida: BufferCampoParseado[]): BufferCampoParseado {
  const primero = corrida[0]
  const ultimo = corrida[corrida.length - 1]
  const cantidad = corrida.reduce((total, buffer) => total + totalHilos(buffer.hilos), 0)
  const grupoLibreId = `libre:${cableId}:${primero.numero}:${ultimo.numero}`
  const muestra = primero.hilos[0]
  const buffersLibres: BufferLibreGuardado[] = corrida.map((buffer) => ({
    bufferId: buffer.bufferId,
    numero: buffer.numero,
    color: buffer.color,
    hilos: buffer.hilos.map((hilo) => ({
      ...hilo,
      grupoLibreId: null,
      buffersLibres: null,
      controlGrupo: false,
    })),
  }))
  const etiqueta = etiquetaLibre(primero.numero, ultimo.numero, cantidad)
  return {
    bufferId: primero.bufferId,
    numero: primero.numero,
    color: COLOR_LIBRE,
    hilos: [
      {
        ...muestra,
        hiloId: `${grupoLibreId}:fila`,
        portId: `${grupoLibreId}:fila`,
        buffer: primero.numero,
        bufferId: primero.bufferId,
        numero: muestra?.numero ?? primero.numero,
        tipoPuerto: "LIBRE",
        etiquetaBloque: etiqueta,
        cantidadHilos: cantidad,
        color: COLOR_LIBRE,
        grupoId: null,
        miembros: null,
        grupoLibreId,
        buffersLibres,
        controlGrupo: false,
      },
    ],
  }
}

function bufferSinConexion(buffer: BufferCampoParseado, usados: Set<string>): boolean {
  return buffer.hilos.length > 0 && buffer.hilos.every((hilo) => !hiloConectado(hilo, usados))
}

/** Une los buffers consecutivos de un cable que no tienen ninguna conexión. */
function colapsarLibres(mufa: MufaCampoParseada): MufaCampoParseada {
  const usados = puertosUsados(mufa)
  let cambio = false
  const cables = mufa.cables.map((cable) => {
    const ordenados = [...cable.buffers].sort((a, b) => a.numero - b.numero)
    const buffers: BufferCampoParseado[] = []
    let corrida: BufferCampoParseado[] = []
    const cerrar = () => {
      if (corrida.length === 0) return
      buffers.push(bloqueLibre(cable.id, corrida))
      cambio = true
      corrida = []
    }
    for (const buffer of ordenados) {
      if (bufferSinConexion(buffer, usados)) {
        const anterior = corrida[corrida.length - 1]
        if (anterior && buffer.numero !== anterior.numero + 1) cerrar()
        corrida.push(buffer)
        continue
      }
      cerrar()
      const sueltos = compactarSueltos(buffer.hilos, usados)
      if (sueltos.cambio) cambio = true
      buffers.push(sueltos.cambio ? { ...buffer, hilos: sueltos.hilos } : buffer)
    }
    cerrar()
    return cambio ? { ...cable, buffers } : cable
  })
  if (!cambio) return mufa
  return {
    ...mufa,
    cables,
    entradas: cables.filter((cable) => cable.rol === "entrada"),
    salidas: cables.filter((cable) => cable.rol === "salida"),
  }
}

function fibrasVisibles(hilo: HiloCampoParseado): HiloCampoParseado[] {
  const cantidad = hilo.cantidadHilos > 0 ? hilo.cantidadHilos : 1
  if (hilo.tipoPuerto === "HILO" && cantidad === 1) {
    return [{ ...hilo, grupoLibreId: null, buffersLibres: null, controlGrupo: false, etiquetaBloque: null }]
  }
  const inicio = hilo.numero > 0 ? hilo.numero : 1
  return Array.from({ length: cantidad }, (_, indice) => {
    const numero = inicio + indice
    const portId = `${hilo.portId}:n${numero}`
    return {
      ...hilo,
      hiloId: portId,
      portId,
      numero,
      color: fiberColor(numero),
      tipoPuerto: "HILO" as const,
      etiquetaBloque: null,
      cantidadHilos: 1,
      grupoId: null,
      miembros: null,
      grupoLibreId: null,
      buffersLibres: null,
      controlGrupo: false,
    }
  })
}

function expandirLibres(
  buffers: BufferCampoParseado[],
  abiertos: ReadonlySet<string>,
): BufferCampoParseado[] {
  if (abiertos.size === 0) return buffers
  return buffers.flatMap((buffer) => {
    const cabeza = buffer.hilos.find((hilo) => hilo.grupoLibreId && hilo.buffersLibres && hilo.buffersLibres.length > 0)
    if (!cabeza?.grupoLibreId || !cabeza.buffersLibres || !abiertos.has(cabeza.grupoLibreId)) return [buffer]
    const control: HiloCampoParseado = {
      ...cabeza,
      hiloId: `${cabeza.grupoLibreId}:control`,
      portId: `${cabeza.grupoLibreId}:control`,
      tipoPuerto: "LIBRE",
      controlGrupo: true,
      cantidadHilos: cabeza.cantidadHilos,
    }
    return cabeza.buffersLibres.map((guardado, indice) => ({
      bufferId: guardado.bufferId,
      numero: guardado.numero,
      color: guardado.color,
      hilos: [...(indice === 0 ? [control] : []), ...guardado.hilos.flatMap(fibrasVisibles)],
    }))
  })
}
