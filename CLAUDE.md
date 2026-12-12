# Huella CRM — notas del proyecto

Florián Rangel gestiona visitas de permisos DIGI en Cáceres, Plasencia, Navalmoral de la Mata y Coria.
Piezas: hoja de Google (EDIFICIOS, VISITAS, WEB, MAPA_COLOR, EN GESTION, INFORME EJECUTIVO) + Apps Script
(`apps-script/Codigo.gs`) + app móvil "Huella CRM" (este repo, Netlify despliega solo desde `main`) + bot Selenium
`C:\Users\range\OneDrive\Escritorio\Automatizacion\bot.py` (fuera de git) que declara las visitas en Digi.

## Cómo trabajar con Florián
- Responder SIEMPRE en español, sencillo y sin tecnicismos. Se lía con explicaciones técnicas o pasos manuales: automatizar y simplificar.
- Commit y push SOLO cuando él lo confirme ("Sí, commit y push"). Rama `main`.
- No mostrar la URL del Apps Script (está en bot.py línea 19 y en Apps Script > Implementar > Gestionar implementaciones).
- No escribir credenciales. Descargar archivos solo con permiso.
- Si tiene dudas sobre cómo hacer algo, preguntarle antes de hacerlo.
- Cuando cambie el Apps Script, avisarle de que debe actualizar la implementación (él dice "Ya he actualizado el Apps Script").

## Reglas de las visitas (la última palabra manda)
- Un edificio = un GESCAL. Un PON agrupa muchos edificios.
- La base de las visitas es TODO lo de la hoja WEB (la descarga de la empresa). El estado de EDIFICIOS se muestra como información.
- Los edificios CONCEDIDO en EDIFICIOS nunca se proponen, en ninguna población.
- Las propuestas se agrupan por PON, con rotación y variedad (no repetir los mismos días); pueden empezar desde donde está el coche.
- **El número de visitas NO tiene que ser 20 sí o sí.** 20 es el objetivo por defecto de una jornada completa, pero Florián puede
  escribir el número que quiera, y si indica horas de otros trabajos el objetivo se ajusta solo en proporción
  (`visitasParaHoras` en `src/utils/propuesta.js`). El número escrito a mano NUNCA se cambia al tocar las horas.
- Denegados (EDIFICIOS) y REGESTIONAR (web) se incluyen: REGESTIONAR entran todos, los denegados con un cupo pequeño.
- Un edificio CUMPLIDA que se visita pasa a FECHA OK.
- Cada parte muestra su horario: lunes a jueves 9–14 y 15–18, viernes 8–15. Las horas de otros trabajos se piden y se dejan libres al final
  del día. Ningún parte cruza la hora de comer. Igual en el bot y en la app.
- Nunca mezclar poblaciones en una propuesta. Los edificios sin PON se quedan como están (no se proponen salvo llaves), agrupados por población.
- La búsqueda debe encontrar también edificios que solo están en la WEB. El mapa muestra la ubicación propia.
- Si una visita firma (CONCEDIDO) o deniega, se escribe en EDIFICIOS y en WEB, sea cual sea el estado que tuviera en la WEB.

## Detalles técnicos útiles
- React 19, Vite 8, Tailwind 4, IndexedDB (`src/services/db.js`), vite-plugin-pwa, Leaflet; Apps Script `doGet`/`doPost`.
- Visitas sin enviar: `sincronizado === false`; se reaplican tras refrescar datos (`reaplicarVisitasPendientes` en `src/hooks/useGoogleSheets.js`).
- La URL del script se guarda en localStorage `huella_crm_script_url` (se pierde si el navegador borra datos del sitio).
- Lógica de PON y cruce WEB×EDIFICIOS: `src/utils/pons.js`. Propuesta del día: `src/utils/propuesta.js`. Horarios: `src/utils/horas.js`.
- Si aparece un concedido en una propuesta: pedirle una captura ANTES de registrar la visita, con calle y número.
- En Windows, para scripts de Python escribir un .py y ejecutar `python -I archivo.py` (los heredocs se cuelgan).
