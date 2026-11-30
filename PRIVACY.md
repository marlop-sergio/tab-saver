# Política de privacidad de Tab Saver

_Última actualización: 30 de noviembre de 2026_

Tab Saver es una extensión de navegador gratuita para guardar, archivar y organizar pestañas. Está diseñada para que **tus datos nunca pasen por servidores del desarrollador**: no hay cuentas propias, ni analítica, ni publicidad.

## Qué datos maneja y dónde se guardan

| Dato | Dónde se guarda |
|---|---|
| URLs, títulos y orden de tus pestañas y ventanas (sesiones) | En tu navegador (`chrome.storage`) y, si lo activas, en tu cuenta de Chrome (sincronización de Chrome) o en tu propio Google Drive |
| Archivo de pestañas | En tus marcadores de Chrome (carpeta «Tab Saver»), que Chrome sincroniza con tu cuenta |
| Miniaturas (capturas reducidas de las pestañas) | En tu navegador y, si conectas Google Drive, en la carpeta oculta de la aplicación en tu Drive |
| Temáticas y ajustes | En tu navegador y en la sincronización de Chrome |
| Copias de seguridad diarias | En la carpeta oculta de la aplicación en tu Google Drive (si lo conectas) |

## Google Drive (opcional)

Si pulsas «Conectar con Google Drive», la extensión pide estos permisos:

- `drive.appdata`: leer y escribir **solo** en una carpeta oculta propia de la extensión dentro de tu Drive.
- `drive.file`: acceder **solo** a los archivos que la propia extensión cree o que tú abras con ella (por ejemplo, una exportación a Google Sheets).

La extensión no puede ver el resto de tu Drive. Los datos van directamente de tu navegador a tu Drive. Puedes desconectar en Ajustes y borrar la carpeta desde Google Drive → Configuración → Administrar aplicaciones.

El uso de la información recibida de las API de Google se ajusta a la [Política de datos de usuario de los servicios de API de Google](https://developers.google.com/terms/api-services-user-data-policy), incluidos los requisitos de uso limitado.

## Peticiones a otras webs

- **Vistas previas**: cuando una tarjeta no tiene miniatura, la extensión puede descargar la página pública de esa URL **sin cookies** para leer su imagen de vista previa (`og:image`). Se puede desactivar en Ajustes.
- **Iconos**: se obtienen del propio navegador (`chrome://favicon`).

## Lo que la extensión no hace

- No lee ni modifica el contenido de las páginas que visitas.
- No envía tus datos al desarrollador ni a terceros.
- No vende ni comparte datos.

## Contacto

Para dudas o para informar de un problema: <https://github.com/marlop-sergio/tab-saver/issues>
