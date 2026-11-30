# Tab Saver

Extensión de Chrome (Manifest V3) para no perder pestañas sin tenerlas abiertas:

- **Archivo por temáticas en tus marcadores**: archiva ventanas enteras o pestañas sueltas (3D, Desarrollo, Decoración…), se cierran y quedan en una carpeta de marcadores sincronizada con tu cuenta.
- **Ahorro de memoria**: suspende las pestañas que no usas y archiva las viejas, con exclusiones, bloqueo y deshacer.
- **Sesiones**: guarda una copia de todas tus ventanas y pestañas **en orden** (URL, título, fijadas, activa, grupos) con **miniaturas**.

Sin cuentas ni servidores: todo queda en tu navegador y en tu cuenta de Google.

## Instalar

1. Descomprime el zip.
2. Abre `chrome://extensions`, activa **Modo de desarrollador** (arriba a la derecha).
3. **Cargar descomprimida** → elige la carpeta `tab-saver`.
4. Repite en tus otros equipos con la misma carpeta. El `manifest.json` lleva una clave fija, así que la extensión tiene el mismo ID en todos (`dkmnnceggicimphocknmnpfkebgephbk`) y comparten el almacenamiento sincronizado.

Para que sincronice, Chrome tiene que tener la sesión iniciada con la sincronización activada, incluida la opción **Extensiones** (Ajustes → Tú y Google → Sincronización).

## Uso

- **Popup** (icono o `Alt+Mayús+T`): nombre opcional, «Guardar sesión», lista de recientes con «Restaurar».
- **Atajo** `Alt+Mayús+S`: guarda al momento. El icono muestra ✓ (sincronizada) o L (solo local).
- **Gestor** (botón «Gestor ↗»): todas las sesiones, búsqueda por nombre/título/URL en todas ellas, miniaturas por ventana, restaurar todo o una sola ventana, abrir pestañas sueltas (Ctrl/Cmd+clic las abre en segundo plano), renombrar, actualizar una sesión con lo que tienes abierto, copiar enlaces en Markdown, exportar/importar JSON.
- **Ajustes**: nombre del equipo, captura automática, autoguardado periódico (una sesión «Autoguardado» por equipo que se va sobrescribiendo), restaurar ahorrando memoria.

Los atajos se cambian en `chrome://extensions/shortcuts`.

## Archivo (marcadores) y ahorro de memoria

El archivo vive en una carpeta de marcadores (por defecto **«Tab Saver»** en la barra de marcadores; se puede cambiar en Ajustes):

```
Tab Saver/
├─ Ventanas/
│   └─ Decoración · 30 nov, 06:56/     ← ventana archivada entera
│        ▶ Abrir ventana (Tab Saver)
│        …enlaces
├─ 3D/                                 ← pestañas sueltas archivadas, las más nuevas arriba
│    ▶ Abrir todo (Tab Saver)
├─ Decoración/
└─ …
```

- Se sincroniza como cualquier marcador (sin el límite de 100 KB), se ve en el móvil y **sigue ahí aunque desinstales la extensión**.
- El marcador **«▶ Abrir…»** abre la carpeta entera como una ventana, con un grupo por temática y las pestañas **suspendidas** (no cargan hasta que entras). Funciona en todos tus PCs con la extensión; en el móvil usa los enlaces normales.
- **Al reabrir algo, sale del archivo** (configurable), así no queda pendiente en tus otros equipos.

**Popup → Memoria:**

- **Archivar ventana**: la ventana actual entera a «Ventanas» y se cierra.
- **Archivar viejas (N)**: las pestañas sin usar desde hace más de N días van a su temática y se cierran.
- **Suspender todo**: libera la memoria de todas las pestañas en segundo plano (siguen en su sitio).
- **Cerrar duplicadas (N)**: cierra las repetidas y se queda la más reciente.
- **Cerrar las abiertas también en <otro equipo>**: si tienes activada en Chrome la sincronización de pestañas abiertas.
- **No archivar nunca esta página**: bloqueo. También desde el **clic derecho** en cualquier página, junto a «Archivar esta pestaña / ventana».
- **Archivadas hace poco** con reabrir de un clic y **Deshacer último**.

**Automático** (Ajustes del gestor): suspender tras X horas sin uso (por defecto 2 h) y, opcionalmente, archivar y cerrar tras N días (por defecto desactivado: solo avisa). Nunca se tocan las fijadas, las que suenan, las activas, las de incógnito, las bloqueadas ni los dominios excluidos (Gmail, Calendar, Meet, WhatsApp… editable).

**Gestor → Archivo**: todo el archivo con miniaturas, búsqueda, abrir una ventana o una temática entera, quitar enlaces (×) y reasignar temáticas (los enlaces se mueven de carpeta solos). Las tarjetas con **punto verde** están abiertas en este equipo; con **punto azul**, en otro.

## Ventanas por temática

**Popup → Temáticas abiertas**: cada temática con sus pestañas abiertas y en cuántas ventanas están.

- **Ventanas**: junta las pestañas de esa temática en ventanas de como mucho **25** (configurable en Ajustes: 15–50). Reutiliza las ventanas que ya son de esa temática, vacía las que sobran y recoloca lo que se pase del máximo. Cada ventana lleva un grupo de color «3D 1/7», «3D 2/7»… con las pestañas ordenadas por web. Las fijadas, las de incógnito y las páginas internas no se mueven.
- **Archivar**: guarda todas las pestañas abiertas de esa temática en su carpeta del archivo y las cierra (con deshacer).
- **Ordenar todo en ventanas**: lo mismo para todas las temáticas; las pestañas sin clasificar se quedan donde están.

Al **reabrir** una temática del archivo («Abrir todo» o el marcador «▶») o restaurar una sesión por temáticas, las pestañas se reparten igual en ventanas de como mucho 25, suspendidas para no cargar la memoria.

> ¿Por qué 25? Con una pantalla de 1920 px los títulos de las pestañas dejan de leerse a partir de unas 15–20 y pasadas 30–40 solo se ven iconos.

## Temáticas

Cada pestaña se clasifica en una temática: 3D, Desarrollo, Decoración, Noticias, Vídeo, Compras, Redes sociales e IA vienen de serie. Se clasifica primero por **dominio**, donde gana la regla más específica, y si no coincide ninguno, por **palabras clave** en el título o la URL, sin distinguir tildes ni mayúsculas.

- **Popup → «Agrupar por temática»** (`Alt+Mayús+G`): crea un grupo de Chrome por temática en cada ventana. Solo agrupa temáticas con 2 o más pestañas y no toca los grupos que hayas creado tú ni las pestañas fijadas. «Desagrupar» los deshace.
- **Gestor → «Por temática»**: muestra la sesión por temáticas en vez de por ventanas. «Restaurar por temáticas» abre una sola ventana con un grupo por temática y sin duplicados. «Abrir en ventana» abre solo una temática.
- **Etiqueta de cada tarjeta**: al pulsarla eliges a qué temática va ese dominio, y la extensión aprende para el futuro. «Sin clasificar» lo excluye.
- **Gestor → «Temáticas»**: crea, renombra, cambia el color, reordena o borra temáticas y edita sus dominios y palabras clave. Las temáticas se sincronizan entre tus equipos.

## Cómo funcionan las miniaturas

Chrome solo deja fotografiar la pestaña **visible** de cada ventana (máximo 2 capturas por segundo). Por eso hay dos modos:

- **Automático** (activado por defecto): cada vez que miras una pestaña y termina de cargar, se guarda su miniatura. Al guardar la sesión se usan las de cada pestaña.
- **Capturar todas** (casilla del popup): activa cada pestaña un instante, la fotografía y vuelve a dejarte donde estabas. Tarda ~0,6–1 s por pestaña; se puede cancelar. Las pestañas suspendidas se saltan salvo que lo actives en Ajustes (habría que recargarlas). Las páginas internas (`chrome://`, Chrome Web Store) no se pueden capturar.

## Límites de la sincronización

`chrome.storage.sync` permite **100 KB en total** por extensión. Los datos se comprimen (deflate) y se trocean en claves de 7 KB, así que caben del orden de **miles de pestañas** en total (en pruebas, 500 pestañas ≈ 12 KB). Si una sesión no cabe, se guarda **solo en local** y se marca como «Local».

Sin Google Drive, las **miniaturas no se sincronizan** (pesarían megas): se quedan en el equipo donde se capturaron. Donde no hay miniatura, el gestor muestra la **imagen de vista previa que publica la propia web** (`og:image`; YouTube se resuelve sin descargar la página). Se pide sin cookies y se guarda en caché; se puede desactivar en Ajustes. Con Google Drive conectado, las miniaturas reales se ven en todos tus equipos.

## Google Drive (opcional)

**Ajustes → Google Drive → «Conectar con Google Drive»**. A partir de ahí, cada 15 minutos y tras cada guardado:

- Las **sesiones** se sincronizan entre tus equipos por Drive (sin el límite de 100 KB). Altas, cambios y borrados en ambos sentidos; si hay conflicto gana la versión más reciente.
- Las **miniaturas** se suben (una por URL, sin duplicados) y se descargan al verlas en otro equipo. Las que ya no usa ninguna sesión ni el archivo se borran.
- Una **copia de seguridad diaria** (sesiones + temáticas), guardando los últimos 7 días, restaurable desde Ajustes.

Todo va a la **carpeta oculta de la aplicación** (`appDataFolder`) de tu propio Drive: no ensucia tu unidad y solo la ve esta extensión. Ver [PRIVACY.md](PRIVACY.md).

### Configurar el client_id (una vez, quien mantenga la extensión)

1. [Google Cloud Console](https://console.cloud.google.com/) → crear proyecto «Tab Saver».
2. **APIs y servicios → Biblioteca → Google Drive API → Habilitar**.
3. **Google Auth Platform → Branding**: nombre, email de soporte, logo, página de inicio y URL de la política de privacidad (este `PRIVACY.md` o una página de GitHub Pages).
4. **Audience**: *External*. En modo *Testing* funciona para hasta 100 usuarios de prueba (añádete). Para todo el mundo: «Publish app» (los permisos usados son *no sensibles*: solo verificación básica).
5. **Data access**: añadir `…/auth/drive.appdata` y `…/auth/drive.file`.
6. **Clients → Create client → «Chrome Extension»**, ID del elemento: `dkmnnceggicimphocknmnpfkebgephbk` (el de la Web Store cuando se publique).
7. Añadir al `manifest.json`:
   ```json
   "oauth2": {
     "client_id": "XXXX.apps.googleusercontent.com",
     "scopes": ["https://www.googleapis.com/auth/drive.appdata", "https://www.googleapis.com/auth/drive.file"]
   }
   ```

Para **Edge u otros navegadores** (sin `getAuthToken`): crear además un cliente de tipo «Aplicación web» con la URI de redirección que muestra Ajustes → Google Drive → Avanzado, y pegar su client_id allí.

## Estructura

```
manifest.json
src/background.js      service worker: guardar, restaurar, captura automática, autoguardado, atajos
src/lib/store.js       sesiones en storage.sync (troceado + compresión) con respaldo local
src/lib/capture.js     miniaturas (captureVisibleTab → JPEG 400 px)
src/lib/sessions.js    foto de ventanas/pestañas/grupos y restauración
src/lib/topics.js      temáticas y clasificación por dominio / palabras clave
src/lib/archive.js     archivo en marcadores (carpetas, ▶ especial, deshacer, recientes)
src/lib/memory.js      suspender, pestañas viejas, duplicadas, bloqueo, otros equipos
src/lib/organize.js    ventanas por temática (máx. por ventana), archivar temáticas, partir ventanas
src/lib/preview.js     vistas previas og:image (y miniaturas de Drive)
src/lib/gdrive.js      cliente de Google Drive (appDataFolder, OAuth)
src/lib/cloud.js       sincronización de sesiones, miniaturas y copias diarias
src/open.*             página del marcador «▶ Abrir…»
src/popup.*            popup
src/manager.*          gestor a pantalla completa
```

## Permisos

`tabs`, `tabGroups` (leer y recrear pestañas y grupos), `storage` + `unlimitedStorage` (sesiones y miniaturas), `alarms` (autoguardado y mantenimiento), `favicon` (iconos de las webs), `bookmarks` (el archivo), `sessions` (ver qué tienes abierto en tus otros equipos), `contextMenus` (clic derecho), `identity` (conectar con tu Google Drive, opcional), y acceso a todos los sitios, que Chrome exige para `captureVisibleTab` y que se usa también para leer la imagen de vista previa de una web. La extensión no lee ni modifica el contenido de las páginas que visitas.
