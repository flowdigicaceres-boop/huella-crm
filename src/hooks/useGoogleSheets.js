// src/hooks/useGoogleSheets.js
import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { db, migrarGeocodes } from '../services/db';
import { construirPons, aplicarEstadoEnWeb } from '../utils/pons';
import { esGescal, revisarWeb } from '../utils/gescal';
import { marcaDeTiempo } from '../utils/fechas';

function registrarVisitaEnMemoriaDiaria(gescalId) {
  try {
    const todayStr = new Date().toLocaleDateString('es-ES');
    const storedDate = localStorage.getItem('huella_daily_counter_date');
    let idsSet = new Set();

    if (storedDate === todayStr) {
      const rawIds = localStorage.getItem('huella_daily_visited_ids');
      if (rawIds) {
        idsSet = new Set(JSON.parse(rawIds));
      }
    } else {
      localStorage.setItem('huella_daily_counter_date', todayStr);
    }

    if (gescalId) {
      idsSet.add(String(gescalId).trim());
    }

    localStorage.setItem('huella_daily_visited_ids', JSON.stringify(Array.from(idsSet)));
  } catch (e) {}
}

export function useGoogleSheets() {
  const [edificios, setEdificios] = useState([]);
  const [visitas, setVisitas] = useState([]);
  const [web, setWeb] = useState(null);
  const [webGuardado, setWebGuardado] = useState(null);
  const [webError, setWebError] = useState('');
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState(null);
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  
  const isSyncingVisitasRef = useRef(false);

  const [scriptUrl, setScriptUrl] = useState(() => localStorage.getItem('huella_crm_script_url') || '');

  const saveScriptUrl = (url) => {
    const trimmedUrl = String(url || '').trim();
    localStorage.setItem('huella_crm_script_url', trimmedUrl);
    setScriptUrl(trimmedUrl);
  };

  const loadLocalData = useCallback(async () => {
    try {
      const localEdificios = await db.getEdificios();
      const localVisitas = await db.getVisitas();
      const localWeb = await db.getWeb();
      setEdificios(localEdificios || []);
      setVisitas(localVisitas || []);
      if (localWeb && localWeb.web) {
        const revision = revisarWeb(localWeb.web);
        if (revision.ok) {
          setWeb(localWeb.web);
          setWebGuardado(localWeb.guardado || null);
        } else {
          // La descarga guardada en el móvil estaba mal pegada: se descarta
          setWeb(null);
          setWebError(revision.mensaje);
          db.saveWeb(null).catch(() => {});
        }
      }
      return { edificios: localEdificios, visitas: localVisitas };
    } catch (e) {
      console.error('Error cargando datos locales:', e);
      return { edificios: [], visitas: [] };
    }
  }, []);

  /**
   * La hoja todavía no sabe nada de las visitas que no se han podido enviar (sin cobertura, fallo de red...).
   * Al descargar los datos hay que volver a aplicarlas encima, o un edificio recién concedido volvería a salir
   * "en gestión" y a proponerse.
   */
  const reaplicarVisitasPendientes = useCallback(async () => {
    const pendientes = (await db.getVisitas())
      .filter((v) => v.sincronizado === false)
      .sort((a, b) => marcaDeTiempo(a.Fecha, a.Hora) - marcaDeTiempo(b.Fecha, b.Hora));
    if (pendientes.length === 0) return;

    const existentes = new Set((await db.getEdificios()).map((e) => String(e.GESCAL26)));
    const guardada = await db.getWeb();
    let web = guardada && guardada.web ? guardada.web : null;
    let webCambiada = false;

    for (const v of pendientes) {
      const gescal = String(v.GESCAL);
      if (v.edificioNuevo && !existentes.has(gescal)) {
        await db.upsertEdificio({ ...v.edificioNuevo, GESCAL26: gescal });
        existentes.add(gescal);
      }
      await db.updateEdificioEstado(gescal, v.Resultado, v.Fecha, v['Próxima visita'] || '', v.Comentario);
      const nueva = web ? aplicarEstadoEnWeb(web, gescal, v.Resultado) : null;
      if (nueva) { web = nueva; webCambiada = true; }
    }
    if (webCambiada) await db.saveWeb(web);
  }, []);

  const sendVisitaToSheets = useCallback(async (visita) => {
    if (!scriptUrl) throw new Error('No Apps Script URL configured');

    const payload = {
      gescal: visita.GESCAL,
      resultado: visita.Resultado,
      comentario: visita.Comentario || '',
      proximaVisita: visita['Próxima visita'] || '',
      fecha: visita.Fecha,
      hora: visita.Hora
    };
    // Edificio que viene de la descarga web y aún no está en la hoja: el servidor lo da de alta
    if (visita.edificioNuevo) payload.edificio = visita.edificioNuevo;

    // Sin 'no-cors' para poder leer la respuesta: la visita solo se da por
    // sincronizada si el Apps Script confirma que la ha guardado.
    const response = await fetch(scriptUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    });

    let result = null;
    try {
      result = await response.json();
    } catch (e) {
      throw new Error('Respuesta ilegible del servidor');
    }
    if (!result || result.success !== true) {
      throw new Error((result && result.error) || 'El servidor no confirmó el guardado');
    }

    return true;
  }, [scriptUrl]);

  const syncPendingVisitas = useCallback(async () => {
    if (!navigator.onLine || !scriptUrl || isSyncingVisitasRef.current) return;
    
    isSyncingVisitasRef.current = true;
    
    try {
      const allVisitas = await db.getVisitas();
      const pending = allVisitas.filter(v => v.sincronizado === false);
      
      if (pending.length === 0) {
        isSyncingVisitasRef.current = false;
        return;
      }
      
      for (const visita of pending) {
        try {
          await sendVisitaToSheets(visita);
          
          const updatedVisita = { ...visita };
          delete updatedVisita.sincronizado;
          
          if (db.updateVisita) {
            await db.updateVisita(updatedVisita);
          } else {
            const currentList = await db.getVisitas();
            await db.saveVisitas(
              currentList.map(v => v.id === visita.id ? updatedVisita : v)
            );
          }
        } catch (err) {
          console.error(`Error al sincronizar visita ${visita.id}:`, err);
        }
      }
      
      await loadLocalData();
    } catch (e) {
      console.error('Error sincronizando visitas pendientes:', e);
    } finally {
      isSyncingVisitasRef.current = false;
    }
  }, [scriptUrl, sendVisitaToSheets, loadLocalData]);

  const fetchData = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    
    const local = await loadLocalData();

    if (!scriptUrl) {
      setError('Configura la URL de Google Apps Script en los Ajustes.');
      setLoading(false);
      return;
    }

    if (!navigator.onLine) {
      setLoading(false);
      return;
    }

    try {
      setSyncing(true);
      const response = await fetch(`${scriptUrl}?_t=${Date.now()}`);
      if (!response.ok) throw new Error('Error al conectar con Google Sheets');
      
      const data = await response.json();
      if (data && data.success) {
        await db.saveEdificios(data.edificios);
        // Si la hoja no devuelve visitas no se borra el historial que ya hay en el móvil
        if (Array.isArray(data.visitas) && data.visitas.length > 0) {
          await db.saveVisitas(data.visitas);
        }
        // Descarga web: si la hoja no la trae (pestaña WEB ausente o con error) se conserva la última guardada
        setWebError(data.webError || '');
        if (data.web) {
          const revision = revisarWeb(data.web);
          if (revision.ok) {
            await db.saveWeb(data.web);
          } else {
            await db.saveWeb(null);       // no se guarda una descarga con las columnas desplazadas
            setWebError(revision.mensaje);
          }
        }

        await reaplicarVisitasPendientes();
        await loadLocalData();
        await syncPendingVisitas();
        setError(null);
      } else {
        throw new Error(data.error || 'La hoja de cálculo devolvió un error');
      }
    } catch (e) {
      console.warn('Sincronización con aviso temporal:', e);
      if (local && local.edificios && local.edificios.length > 0) {
        setError('Error de sincronización de red. Usando datos locales.');
        setTimeout(() => setError(null), 4000);
      } else {
        setError(`Error de sincronización (${e.message || e}). Revisa tu conexión.`);
      }
    } finally {
      setSyncing(false);
      setLoading(false);
    }
  }, [scriptUrl, loadLocalData, syncPendingVisitas, reaplicarVisitasPendientes]);

  // REGISTRO DE VISITA CON HISTORIAL ACUMULATIVO DE COMENTARIOS
  const registrarVisita = async (gescal, resultado, comentario, proximaVisita) => {
    const now = new Date();
    
    const dayStr = String(now.getDate()).padStart(2, '0');
    const monthStr = String(now.getMonth() + 1).padStart(2, '0');
    const yearStr = String(now.getFullYear());
    const fecha = `${dayStr}/${monthStr}/${yearStr}`;
    const hora = now.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
    
    const comentarioLimpio = String(comentario || '').trim();

    // Nunca se registra una visita con un GESCAL que no lo es (datos mal pegados): marcaría varios edificios a la vez
    if (!esGescal(gescal)) {
      throw new Error('Este edificio no tiene un GESCAL válido. Revisa la pestaña WEB de tu hoja (columnas desplazadas).');
    }

    // El historial de la finca se construye con las visitas (hoja VISITAS);
    // COMENTARIO del edificio guarda solo el último comentario, igual que hace el Apps Script.
    const nuevaVisita = {
      Fecha: fecha,
      Hora: hora,
      GESCAL: gescal,
      Resultado: resultado,
      Comentario: comentarioLimpio || resultado,
      'Próxima visita': proximaVisita || '',
      sincronizado: false
    };

    // Primera visita a un edificio que solo está en la descarga web: se da de alta en el CRM
    const edificioWeb = (pons?.edificiosSoloWeb || []).find(e => String(e.GESCAL26) === String(gescal));
    if (edificioWeb) {
      const { 'ESTADO WEB': _estadoWeb, _soloWeb, ...datosFijos } = edificioWeb;
      nuevaVisita.edificioNuevo = {
        POBLACION: datosFijos.POBLACION,
        'TIPO-VIA': datosFijos['TIPO-VIA'],
        'NOMBRE-VIA': datosFijos['NOMBRE-VIA'],
        NUM: datosFijos.NUM,
        'ZONA-GPON': datosFijos['ZONA-GPON'],
        TOTALES: datosFijos.TOTALES,
        'TIPO-DE-PERMISO': datosFijos['TIPO-DE-PERMISO'],
        CLIENTES: datosFijos.CLIENTES
      };
    }

    try {
      registrarVisitaEnMemoriaDiaria(gescal);

      // Guardar visita en IndexedDB y actualizar el edificio con el último comentario
      const savedVisitaObj = await db.addVisita(nuevaVisita);
      if (edificioWeb) await db.upsertEdificio(edificioWeb);
      await db.updateEdificioEstado(gescal, resultado, fecha, proximaVisita || '', nuevaVisita.Comentario);
      // El mismo estado en la copia local de la hoja WEB, para que ambas coincidan (el Apps Script hace lo mismo en la hoja)
      try {
        const guardada = await db.getWeb();
        const webNueva = guardada && guardada.web ? aplicarEstadoEnWeb(guardada.web, gescal, resultado) : null;
        if (webNueva) await db.saveWeb(webNueva);
      } catch (errWeb) {
        console.warn('No se pudo reflejar el estado en la copia local de WEB:', errWeb);
      }
      await loadLocalData();
      
      // Enviar a Google Sheets
      if (navigator.onLine && scriptUrl) {
        try {
          await sendVisitaToSheets(savedVisitaObj);
          
          const syncedVisitaObj = { ...savedVisitaObj };
          delete syncedVisitaObj.sincronizado;
          
          if (db.updateVisita) {
            await db.updateVisita(syncedVisitaObj);
          } else {
            const currentVisitas = await db.getVisitas();
            await db.saveVisitas(
              currentVisitas.map(v => v.id === savedVisitaObj.id ? syncedVisitaObj : v)
            );
          }
          
          await loadLocalData();
        } catch (e) {
          console.warn('Sincronización inmediata fallida, se enviará online:', e);
        }
      }
      
      return true;
    } catch (e) {
      console.error('Error registrando visita:', e);
      throw e;
    }
  };

  // Cruce de la descarga web con el CRM, agrupado por PON (se recalcula con cada dato nuevo)
  const pons = useMemo(() => construirPons(web, edificios), [web, edificios]);

  // Edificios del CRM + los que solo están en la web (para abrir su ficha y registrar visitas)
  const edificiosConWeb = useMemo(
    () => (pons ? [...edificios, ...pons.edificiosSoloWeb] : edificios),
    [edificios, pons]
  );

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      syncPendingVisitas();
    };
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [syncPendingVisitas]);

  // Una sola vez al arrancar: descarta las coordenadas guardadas con el buscador antiguo
  useEffect(() => {
    migrarGeocodes();
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  return {
    edificios,
    edificiosConWeb,
    pons,
    webError,
    webGuardado,
    visitas,
    loading,
    syncing,
    error,
    isOnline,
    scriptUrl,
    saveScriptUrl,
    fetchData,
    registrarVisita,
    syncPendingVisitas
  };
}