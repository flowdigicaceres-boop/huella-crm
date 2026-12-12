// src/utils/propuesta.js
// Propuesta del día: dada una población, elige unas 20 visitas agrupadas en los PON necesarios,
// sin mandarte de un extremo a otro de la población, e incluye algún PON de objetivo bajo
// para poder declarar ahí horas sin cargarte objetivo. Es una SUGERENCIA: no escribe nada.
import {
  centroDePon, distanciaKm, esEstadoDenegado, esEstadoConcedido, esRegestionar, esSinPon
} from './pons.js';
import {
  recomendarHoras, horasDeJornada, bloquesDeJornada, repartirOtrasHoras, planificarHorario
} from './horas.js';

export const VISITAS_POR_DEFECTO = 20;

/**
 * Cuántas visitas caben en la jornada si parte de ella se dedica a otros trabajos.
 * Una jornada completa son VISITAS_POR_DEFECTO visitas; con menos horas libres se reparte en proporción
 * (8 h → 20, 6 h libres → 15, 4 h libres → 10). Siempre al menos 1.
 */
export function visitasParaHoras(otrasHoras, jornada) {
  const total = Number(jornada) > 0 ? Number(jornada) : 8;
  const libres = Math.max(0, total - Math.max(0, Number(otrasHoras) || 0));
  return Math.max(1, Math.round((VISITAS_POR_DEFECTO * libres) / total));
}
export const DIAS_SIN_REPETIR = 7;          // no se proponen edificios visitados en los últimos 7 días
export const DIAS_SIN_REPETIR_LLAVES = 5;   // los de fecha de llaves son prioritarios, pero no se repiten antes de 5 días
export const DIAS_DESCANSO_PREFERIDO = 14;  // se prefieren edificios sin contactar desde hace 14 días o más; los de 7 a 13 solo si falta material
export const FRACCION_ESPECIALES = 0.25;    // cupo de denegados a reintentar: ~25 % de las visitas (mínimo 3). Los REGESTIONAR entran todos
export const DIAS_HISTORIAL_PROPUESTAS = 3; // lo propuesto en los 3 días anteriores y no hecho pasa a ir después
const PENALIZACION_REPETIDO_KM = 0.08;      // cada edificio ya propuesto y no hecho "aleja" 80 m a su PON (más variedad)
export const OBJETIVO_BAJO = 3.75;          // "objetivo bajo": 3,75 o menos (incluye los finalizados, 0)
export const MAX_PONS_BAJOS = 3;            // como mucho 3 PON de objetivo bajo
export const FRACCION_VISITAS_BAJAS = 0.3;  // alrededor de un 30 % de las visitas van a PON de objetivo bajo
const PENALIZACION_POR_PON_KM = 0.15;       // a igual cercanía se prefieren menos PON (menos partes)
const COLCHON_CLUSTER = 1.3;                // el grupo de PON cercanos tiene margen para elegir

function aFecha(dmy) {
  const m = String(dmy || '').match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  return m ? new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1])) : null;
}

/** Días desde una fecha dd/mm/yyyy; Infinity si no hay fecha. */
export function diasDesde(dmy, hoy) {
  const f = aFecha(dmy);
  if (!f) return Infinity;
  const hoy0 = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());
  return Math.round((hoy0 - f) / 86400000);
}

/** Días desde el último contacto: la última visita registrada en el CRM o la última vez declarado Contactado en la web (la más reciente). */
export function diasDesdeContacto(e, hoy) {
  return Math.min(diasDesde(e['ULTIMA-VISITA'], hoy), diasDesde(e['FECHA-CONTACTADO'], hoy));
}

/**
 * Edificios que ya se propusieron en los últimos días (sin contar hoy) y no se visitaron.
 * historial: { 'dd/mm/yyyy': [GESCAL26, ...] }. Devuelve Map GESCAL26 -> veces propuesto.
 */
export function propuestasRecientes(historial = {}, hoy = new Date(), dias = DIAS_HISTORIAL_PROPUESTAS) {
  const m = new Map();
  Object.entries(historial || {}).forEach(([fecha, lista]) => {
    const d = diasDesde(fecha, hoy);
    if (d >= 1 && d <= dias && Array.isArray(lista)) {
      lista.forEach((g) => m.set(String(g), (m.get(String(g)) || 0) + 1));
    }
  });
  return m;
}

const CLAVE_HISTORIAL = 'huella_propuestas_historial';

/** Historial de lo que se ha propuesto cada día (guardado en el móvil). */
export function leerHistorialPropuestas() {
  try {
    const raw = localStorage.getItem(CLAVE_HISTORIAL);
    const h = raw ? JSON.parse(raw) : {};
    return h && typeof h === 'object' ? h : {};
  } catch (e) {
    return {};
  }
}

/** Anota los edificios propuestos hoy (suma a lo ya propuesto hoy) y olvida lo de hace más de 10 días. */
export function guardarPropuestaDeHoy(gescales, hoy = new Date()) {
  try {
    const p = (n) => String(n).padStart(2, '0');
    const clave = `${p(hoy.getDate())}/${p(hoy.getMonth() + 1)}/${hoy.getFullYear()}`;
    const h = leerHistorialPropuestas();
    h[clave] = Array.from(new Set([...(h[clave] || []), ...gescales.map(String)]));
    Object.keys(h).forEach((f) => { if (diasDesde(f, hoy) > 10) delete h[f]; });
    localStorage.setItem(CLAVE_HISTORIAL, JSON.stringify(h));
  } catch (e) { /* sin almacenamiento: no pasa nada */ }
}

/** Orden dentro de un PON: lo normal primero; los que tienen avisos (según tu hoja o según la web) después, pero también se visitan. */
function prioridadEstado(e) {
  const web = String(e['ESTADO WEB'] || '').toUpperCase();
  if (web !== 'EN GESTION' && web !== 'REGESTIONAR') return 4;   // la web lo tiene denegado, protegido...
  if (web === 'REGESTIONAR') return 1;
  if (esEstadoConcedido(e['ESTADO IC'])) return 3;               // concedido en tu hoja (falta subirlo)
  if (esEstadoDenegado(e['ESTADO IC'])) return 2;                // denegado en tu hoja (reintento)
  return 0;
}

/** Dentro de un PON: llaves primero, luego lo no propuesto estos días, En gestión/Regestionar, y los contactados hace más tiempo. */
/** Edificio "poco descansado": contactado hace menos de DIAS_DESCANSO_PREFERIDO días (los de llaves no cuentan). Se propone solo si falta material. */
function pocoDescansado(e, hoy) {
  return !e.llaves && diasDesdeContacto(e, hoy) < DIAS_DESCANSO_PREFERIDO;
}

function ordenarEdificios(lista, hoy, recientes) {
  const veces = (e) => recientes.get(String(e.GESCAL26)) || 0;
  return [...lista].sort((a, b) => {
    const llaves = (b.llaves ? 1 : 0) - (a.llaves ? 1 : 0);
    if (llaves) return llaves;
    const descanso = (pocoDescansado(a, hoy) ? 1 : 0) - (pocoDescansado(b, hoy) ? 1 : 0);
    if (descanso) return descanso;                        // los contactados hace poco, después de los que llevan más tiempo sin visitar
    const repetido = veces(a) - veces(b);                 // lo que ya se propuso y no se hizo, después
    if (repetido) return repetido;
    const estado = prioridadEstado(a) - prioridadEstado(b);
    if (estado) return estado;
    const da = diasDesdeContacto(a, hoy);
    const db = diasDesdeContacto(b, hoy);
    if (da === db) return 0;
    return db > da ? 1 : -1;
  });
}

/** Edificios que se pueden proponer de un PON: todos los de la hoja WEB (menos, si se pide, los denegados en tu hoja). */
export function visitablesDelPon(pon, incluirDenegados = true) {
  if (incluirDenegados) return pon.gestionables;
  return pon.gestionables.filter((e) => e._aviso !== 'denegado-crm');
}

/** relajar: para completar el objetivo se admiten también los contactados hace menos de 7 días (menos los de hoy). */
function elegibles(pon, hoy, excluidos, incluirDenegados, relajar = false) {
  return visitablesDelPon(pon, incluirDenegados).filter((e) => {
    if (excluidos.has(String(e.GESCAL26))) return false;
    // Lo que tu hoja EDIFICIOS ya tiene CONCEDIDO no se vuelve a proponer, aunque la web aún no lo tenga concedido
    if (esEstadoConcedido(e['ESTADO IC'])) return false;
    const dias = diasDesdeContacto(e, hoy);
    if (relajar) return dias >= 1;
    // Con fecha de llaves entran aunque lleven poco tiempo, pero no todos los días: se respeta un margen más corto
    if (e.llaves) return dias >= DIAS_SIN_REPETIR_LLAVES;
    if (esSinPon(pon.id)) return false;   // "sin PON" no es un PON real (edificios dispersos): solo si tienen llaves
    return dias >= DIAS_SIN_REPETIR;
  });
}

const esBajo = (c) => c.pon.objetivo !== null && c.pon.objetivo !== undefined && c.pon.objetivo <= OBJETIVO_BAJO;
const dist = (a, b) => distanciaKm(a.lat, a.lon, b.lat, b.lon);

function clusterDesde(semilla, ubicados, meta, metaActivos) {
  const orden = [...ubicados].sort((a, b) => dist(semilla.centro, a.centro) - dist(semilla.centro, b.centro));
  const lista = [];
  let suma = 0;
  let sumaActivos = 0;
  for (const c of orden) {
    lista.push(c);
    suma += c.edificios.length;
    if (!esBajo(c)) sumaActivos += c.edificios.length;
    // el grupo debe tener visitas de sobra en total y en PON activos (la mayoría va a PON activos)
    if (suma >= meta && sumaActivos >= metaActivos) break;
  }
  const radio = lista.length > 1 ? dist(semilla.centro, lista[lista.length - 1].centro) : 0;
  const repetidos = lista.reduce((a, c) => a + c.repetidos, 0);
  return {
    semilla, lista, suma, radio,
    score: radio + PENALIZACION_POR_PON_KM * lista.length + PENALIZACION_REPETIDO_KM * repetidos
  };
}

function mediaCentros(lista) {
  return {
    lat: lista.reduce((a, c) => a + c.centro.lat, 0) / lista.length,
    lon: lista.reduce((a, c) => a + c.centro.lon, 0) / lista.length
  };
}

/** Recorrido sugerido: vecino más cercano empezando por el punto de salida (si lo hay). */
function ordenarRecorrido(grupos, salida) {
  const con = grupos.filter((g) => g.centro);
  const sin = grupos.filter((g) => !g.centro);
  const ruta = [];
  let actual = salida;
  const pendientes = [...con];
  while (pendientes.length) {
    let mejor = 0;
    if (actual) {
      let dMin = Infinity;
      pendientes.forEach((g, i) => {
        const d = dist(actual, g.centro);
        if (d < dMin) { dMin = d; mejor = i; }
      });
    }
    const [g] = pendientes.splice(mejor, 1);
    ruta.push(g);
    actual = g.centro;
  }
  return [...ruta, ...sin];
}

/**
 * pons: resultado de construirPons. geocodes: { GESCAL26: {lat, lon} }.
 * semilla: 0 = mejor propuesta; 1, 2... = otras alternativas. excluir: GESCAL26 que no se quieren.
 * posicion: { lat, lon } opcional; si está, la propuesta arranca en el PON más cercano.
 */
export function proponerDia({
  pons, poblacion, n = VISITAS_POR_DEFECTO, geocodes = {}, hoy = new Date(),
  posicion = null, semilla = 0, excluir = [], jornada = horasDeJornada(hoy), incluirDenegados = true,
  historial = {}, otrasHoras = 0
}) {
  if (!pons) return { vacio: true, motivo: 'sin-datos' };
  const excluidos = new Set(excluir.map(String));
  const recientes = propuestasRecientes(historial, hoy);

  const construir = (relajar, conDenegados) => pons.pons
    .filter((p) => p.poblacion === poblacion)
    .map((pon) => {
      const edificios = ordenarEdificios(elegibles(pon, hoy, excluidos, conDenegados, relajar), hoy, recientes);
      return {
        pon,
        edificios,
        centro: centroDePon(pon, geocodes),
        // cuántos de sus edificios se visitaron hace poco o ya se propusieron estos días y no se hicieron: el PON pierde prioridad
        repetidos: edificios.filter((e) => recientes.has(String(e.GESCAL26)) || pocoDescansado(e, hoy)).length
      };
    })
    .filter((c) => c.edificios.length > 0);
  const contar = (lista) => lista.reduce((a, c) => a + c.edificios.length, 0);

  // Siempre se intenta llegar al objetivo (n visitas): si faltan edificios, primero se admiten los contactados
  // hace menos de 7 días (los más antiguos antes) y, si aun así faltan, los denegados en tu hoja para reintentar.
  const avisos = [];
  let candidatos = construir(false, incluirDenegados);
  if (contar(candidatos) < n) {
    candidatos = construir(true, incluirDenegados);
    if (contar(candidatos) < n && !incluirDenegados) {
      const conDen = construir(true, true);
      if (contar(conDen) > contar(candidatos)) {
        candidatos = conDen;
        avisos.push('Para llegar al objetivo se han incluido denegados de tu hoja (reintento de firma).');
      }
    }
  }

  const disponibles = contar(candidatos);
  if (disponibles === 0) return { vacio: true, motivo: 'sin-edificios' };

  const objetivoVisitas = Math.min(n, disponibles);
  const ubicados = candidatos.filter((c) => c.centro);
  const sinUbicar = candidatos.length - ubicados.length;

  // ---- 1. Grupo de PON cercanos entre sí ----
  let cluster = null;
  if (ubicados.length > 0) {
    const meta = Math.ceil(objetivoVisitas * COLCHON_CLUSTER);
    const cuotaBajos = Math.max(1, Math.round(FRACCION_VISITAS_BAJAS * objetivoVisitas));
    const metaActivos = Math.ceil((objetivoVisitas - cuotaBajos) * COLCHON_CLUSTER);
    let semillas;
    if (posicion) {
      // Cercanía a tu posición, pero un PON cuyos edificios ya se propusieron estos días y no se hicieron cede el puesto a otro
      const lejania = (c) => dist(posicion, c.centro) + PENALIZACION_REPETIDO_KM * c.repetidos;
      semillas = [...ubicados].sort((a, b) => lejania(a) - lejania(b)).slice(0, 15);
    } else {
      semillas = [...ubicados].sort((a, b) => (b.edificios.length - b.repetidos) - (a.edificios.length - a.repetidos)).slice(0, 15);
    }
    const vistos = new Set();
    const ranking = [];
    semillas.forEach((s) => {
      const c = clusterDesde(s, ubicados, meta, metaActivos);
      const clave = c.lista.map((x) => x.pon.id).sort().join('|');
      if (!vistos.has(clave)) { vistos.add(clave); ranking.push(c); }
    });
    if (!posicion) ranking.sort((a, b) => a.score - b.score);
    cluster = ranking[semilla % ranking.length];
  }

  // ---- 2. Elegir las visitas ----
  const elegidos = new Map(); // id del PON -> { c, edificios: [] }
  let total = 0;
  const tomar = (c, max, filtro = () => true) => {
    let ya = elegidos.get(c.pon.id);
    if (!ya) { ya = { c, edificios: [] }; }
    const nuevos = c.edificios.filter((e) => filtro(e) && !ya.edificios.includes(e)).slice(0, Math.max(0, max));
    if (nuevos.length) {
      ya.edificios.push(...nuevos);
      elegidos.set(c.pon.id, ya);
      total += nuevos.length;
    }
    return nuevos.length;
  };

  // 2a. Edificios con fecha de llaves de la población: siempre
  candidatos.forEach((c) => {
    if (total < objetivoVisitas) tomar(c, objetivoVisitas - total, (e) => e.llaves);
  });

  // 2a'. Edificios a revisar a propósito (primero los de los PON del grupo cercano, luego los demás):
  //  - REGESTIONAR en la web: la web pide volver a gestionarlos, entran todos (hasta completar el objetivo).
  //  - Denegados de tu hoja (reintento de firma): solo un cupo pequeño.
  const esRegest = (e) => String(e['ESTADO WEB'] || '').toUpperCase() === 'REGESTIONAR' && !esEstadoDenegado(e['ESTADO IC']);
  const esDenegado = (e) => esEstadoDenegado(e['ESTADO IC']);
  const prioridadCluster = cluster ? new Set(cluster.lista.map((c) => c.pon.id)) : new Set();
  const ordenCluster = [...candidatos]
    .sort((a, b) => (prioridadCluster.has(b.pon.id) ? 1 : 0) - (prioridadCluster.has(a.pon.id) ? 1 : 0));
  ordenCluster.forEach((c) => {
    if (total < objetivoVisitas) tomar(c, objetivoVisitas - total, esRegest);
  });
  let cupoDenegados = Math.max(3, Math.round(FRACCION_ESPECIALES * objetivoVisitas));
  ordenCluster.forEach((c) => {
    if (cupoDenegados > 0 && total < objetivoVisitas) {
      cupoDenegados -= tomar(c, Math.min(cupoDenegados, objetivoVisitas - total), esDenegado);
    }
  });

  // 2b. PON de objetivo bajo (o 0) cerca del grupo, para poder declarar ahí más horas
  if (cluster) {
    const centro = mediaCentros(cluster.lista);
    const maxDist = Math.max(cluster.radio * 1.5, 2);
    const bajos = ubicados
      .filter((c) => esBajo(c) && dist(centro, c.centro) <= maxDist)
      .sort((a, b) => dist(centro, a.centro) - dist(centro, b.centro))
      .slice(0, MAX_PONS_BAJOS);
    let cuota = Math.max(1, Math.round(FRACCION_VISITAS_BAJAS * objetivoVisitas));
    for (const c of bajos) {
      if (cuota <= 0 || total >= objetivoVisitas) break;
      cuota -= tomar(c, Math.min(cuota, objetivoVisitas - total));
    }
    if (bajos.length === 0) {
      avisos.push('No hay ningún PON de objetivo bajo cerca: las horas se repartirán entre PON de objetivo alto.');
    }
  }

  // 2c. El resto, en PON activos del grupo: primero los que tienen más edificios (menos partes)
  const base = cluster ? cluster.lista : [];
  const activos = base
    .filter((c) => !esBajo(c))
    .sort((a, b) => (b.edificios.length - b.repetidos) - (a.edificios.length - a.repetidos) || dist(cluster.semilla.centro, a.centro) - dist(cluster.semilla.centro, b.centro));
  for (const c of activos) {
    if (total >= objetivoVisitas) break;
    tomar(c, objetivoVisitas - total);
  }

  // 2d. Si aún faltan, lo más cercano que quede (primero el resto del grupo, luego el resto de la población)
  if (total < objetivoVisitas) {
    const centro = cluster ? mediaCentros(cluster.lista) : null;
    const resto = [...candidatos].sort((a, b) => {
      if (!centro || !a.centro || !b.centro) return (b.centro ? 1 : 0) - (a.centro ? 1 : 0) || (b.edificios.length - b.repetidos) - (a.edificios.length - a.repetidos);
      return dist(centro, a.centro) - dist(centro, b.centro);
    });
    for (const c of resto) {
      if (total >= objetivoVisitas) break;
      tomar(c, objetivoVisitas - total);
    }
  }

  // ---- 3. Recorrido y horas ----
  const grupos = ordenarRecorrido(
    Array.from(elegidos.values()).map(({ c, edificios }) => ({
      pon: c.pon, centro: c.centro, edificios, tipo: esBajo(c) ? 'bajo' : 'activo'
    })),
    posicion || (cluster ? cluster.semilla.centro : null)
  );

  let kmRecorrido = 0;
  grupos.forEach((g, i) => {
    const previo = grupos[i - 1];
    g.kmDesdeAnterior = previo && previo.centro && g.centro ? dist(previo.centro, g.centro) : null;
    if (g.kmDesdeAnterior) kmRecorrido += g.kmDesdeAnterior;
  });

  const conCentro = grupos.filter((g) => g.centro);
  let dispersionKm = 0;
  conCentro.forEach((a) => conCentro.forEach((b) => { dispersionKm = Math.max(dispersionKm, dist(a.centro, b.centro)); }));

  // Horario: 9-14 y 15-18 (lunes a jueves) o 8-15 (viernes). Las horas de otros trabajos se dejan libres al final de la jornada
  // y el resto se reparte entre los partes, que se colocan uno tras otro desde la hora de entrada sin cruzar el descanso.
  const bloques = bloquesDeJornada(hoy);
  const jornadaTotal = horasDeJornada(hoy);
  const otras = Math.min(jornadaTotal, Math.max(0, Math.round((Number(otrasHoras) || 0) * 4) / 4));
  const { libres, reservadas } = repartirOtrasHoras(bloques, otras);
  const horasVisitas = jornadaTotal - otras;
  const { horas: horasBase, coste, costeBase } = recomendarHoras(grupos.map((g) => ({ objetivo: g.pon.objetivo })), horasVisitas);
  const { horas, horarios } = horasVisitas > 0 ? planificarHorario(horasBase, libres) : { horas: horasBase, horarios: horasBase.map(() => []) };
  grupos.forEach((g, i) => { g.horas = horas[i]; g.horario = horarios[i]; });

  const repetidosHoy = grupos.flatMap((g) => g.edificios).filter((e) => !e.llaves && diasDesdeContacto(e, hoy) < DIAS_SIN_REPETIR).length;
  if (repetidosHoy > 0) {
    avisos.push(`Para completar las ${n} visitas se incluyen ${repetidosHoy} edificios contactados hace menos de ${DIAS_SIN_REPETIR} días (los de contacto más antiguo, primero).`);
  }
  if (total < n) avisos.push(`Solo hay ${total} edificios disponibles en esta población (quitando los visitados hoy).`);
  if (sinUbicar > 0) avisos.push(`${sinUbicar} PON aún sin ubicar en el mapa: la cercanía puede no ser perfecta.`);

  return {
    vacio: false,
    grupos,
    jornada: jornadaTotal,
    otrasHoras: otras,
    horasVisitas,
    reservadas,
    nVisitas: total,
    objetivoVisitas: n,
    coste,
    costeBase,
    kmRecorrido,
    dispersionKm,
    sinUbicar,
    avisos
  };
}
