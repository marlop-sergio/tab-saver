# Tab Saver

Extensión de Chrome (Manifest V3) que guarda tus ventanas y pestañas abiertas **en orden** —URL, título, pestañas fijadas, pestaña activa y grupos con su nombre y color—, las **sincroniza con tu cuenta de Chrome** y guarda una **miniatura de lo que se ve en cada pestaña**.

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

Las **miniaturas no se sincronizan** (pesarían megas): se quedan en el equipo donde se capturaron. En los otros equipos la sesión se ve con los iconos de las webs.

## Estructura

```
manifest.json
src/background.js      service worker: guardar, restaurar, captura automática, autoguardado, atajos
src/lib/store.js       sesiones en storage.sync (troceado + compresión) con respaldo local
src/lib/capture.js     miniaturas (captureVisibleTab → JPEG 400 px)
src/lib/sessions.js    foto de ventanas/pestañas/grupos y restauración
src/popup.*            popup
src/manager.*          gestor a pantalla completa
```

## Permisos

`tabs`, `tabGroups` (leer y recrear pestañas y grupos), `storage` + `unlimitedStorage` (sesiones y miniaturas), `alarms` (autoguardado), `favicon` (iconos de las webs), y acceso a todos los sitios, que Chrome exige para `captureVisibleTab`. La extensión no lee ni modifica el contenido de las páginas.
