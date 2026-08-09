# GIMPX

Editor de imágenes y texturas que corre en **localhost**, **online** y como
**aplicación de escritorio**. Toma el modelo de imagen de **GIMP**, la
ergonomía de **Photoshop** y la inmediatez de **Paint.NET**, y añade lo que
ninguno de los tres trae de serie: un flujo completo de **texturas repetibles
y mapas PBR**.

El editor es el mismo en los tres sitios: los mismos módulos, las mismas
paletas, los mismos 66 filtros. Lo único que cambia es dónde acaban los
archivos, y de eso se ocupa `platform.js` para que el resto del código nunca
tenga que preguntarlo.

```bash
npm start                # compila el release, abre la app y levanta localhost
npm run dev              # sólo el servidor, sin compilar nada (bucle rápido)
npm run build:web        # dist/web para cualquier hosting estático
```

`npm start` es el comando completo: compila los binarios de escritorio, abre la
aplicación ya compilada y deja además <http://127.0.0.1:5173> funcionando. Se
para cerrando la ventana o con Ctrl+C, y se lleva las dos cosas por delante.

| | localhost | online | escritorio |
|---|---|---|---|
| Cómo se sirve | `node public/server.js` | archivos estáticos | Neutralino |
| Proyectos | `workspace/projects/` | IndexedDB del navegador | `Documentos/GIMPX/projects` |
| Exportar a carpeta | `workspace/exports/` | carpeta que elijas¹ | `Documentos/GIMPX/exports` |
| Guardar archivo suelto | descarga | descarga | diálogo nativo |
| Sin conexión | sí | sí (service worker) | sí |

¹ con la API de acceso al sistema de archivos (Chrome y Edge); si no está, se
descargan los archivos.

```bash
npm run check    # autocomprobación (85 pruebas, sin navegador)
```

## `npm start`

```bash
npm start
```

Hace, en este orden:

1. **Descarga el framework** de escritorio si falta (sólo la primera vez, y
   necesita red). Si no la hay, avisa y sigue con localhost en lugar de dejarte
   sin nada.
2. **Compila el release**: `dist/gimpx/` con los siete binarios y
   `dist/gimpx-release.zip`.
3. **Levanta localhost** en <http://127.0.0.1:5173> y espera a que confirme que
   está escuchando antes de continuar.
4. **Abre la aplicación compilada** — el binario de verdad, no el modo
   desarrollo.

Cerrar la ventana termina el comando y apaga el servidor; Ctrl+C hace lo mismo.
Si el puerto está ocupado lo dice con claridad en lugar de fallar a medias.

Opciones: `npm start -- --port 8080 --host 0.0.0.0 --open`, y para saltarse
fases, `--no-build`, `--no-desktop`, `--no-server`.

Mientras se trabaja en el editor conviene `npm run dev`, que arranca sólo el
servidor y no compila: recargar el navegador basta para ver los cambios.

## Las tres plataformas

### 1 · localhost

```bash
npm run dev              # servidor solo, abre el navegador
npm start -- --no-desktop  # servidor solo, sin abrir nada
```

Abre <http://127.0.0.1:5173>. Opciones: `--port 8080`, `--host 0.0.0.0`, `--open`.
Es el modo con más capacidades: el servidor guarda proyectos y escribe
exportaciones en `workspace/`, y expone la API JSON de la tabla de más abajo.

### 2 · online

```bash
npm run build:web        # genera dist/web
npm run web:serve        # el mismo servidor, con --root dist/web y sin API
```

`dist/web` es autocontenido y usa rutas relativas, así que funciona igual en la
raíz de un dominio que en `usuario.github.io/gimpx/`. Se sube tal cual a
GitHub Pages, Netlify, Cloudflare Pages o un bucket. Incluye un service worker
con la aplicación entera precacheada —una vez abierta, el editor funciona sin
conexión— y un manifiesto que permite instalarla como aplicación. La versión
del service worker es el hash del contenido: cada despliegue invalida la caché
anterior sin tocar un número a mano.

Sin servidor detrás no hay carpeta donde escribir, así que los proyectos viven
en IndexedDB y los archivos salen por descarga (o a una carpeta que elijas, si
el navegador trae la API de acceso al sistema de archivos).

### 3 · escritorio

Normalmente basta `npm start`, que compila y abre la aplicación. Los pasos
sueltos siguen ahí:

```bash
npm run desktop:setup    # descarga el framework Neutralino (una vez, necesita red)
npm run desktop          # modo desarrollo: abre la ventana sin compilar el release
npm run desktop:build    # sólo compila: binarios de las siete plataformas + release .zip
```

`desktop:build` produce, desde cualquier sistema, los ejecutables de Windows
x64, Linux x64/arm64/armhf y macOS Intel/Apple Silicon/universal. Cada binario
necesita el `resources.neu` que queda a su lado; todo va también empaquetado en
`dist/gimpx-release.zip`.

Compilar desde Windows tiene una pega heredada del framework: los binarios de
Linux y macOS salen sin permiso de ejecución, porque el CLI se salta el `chmod`
cuando el anfitrión es Windows. Quien los reciba necesita `chmod +x <binario>`
una vez. Compilando desde Linux o macOS el permiso ya viene puesto.

El escritorio es la única plataforma con diálogos nativos de guardado, y
guarda el trabajo en `Documentos/GIMPX/` en lugar de dentro de la aplicación,
para que siga funcionando cuando se instala en una carpeta de sólo lectura.

---

## Qué trae

### Modelo de imagen (de GIMP)

- **Capas** de tamaño completo con opacidad, 17 modos de fusión, bloqueo total
  y bloqueo de transparencia.
- **Grupos** anidables que se componen de forma recursiva, de modo que la
  opacidad y el modo de fusión del grupo se aplican al resultado ya aplanado.
- **Máscaras de capa** en escala de grises: negro oculta, blanco revela, gris
  es semitransparente. Se pintan con cualquier herramienta y se pueden aplicar,
  desactivar o descartar.
- **Máscaras de recorte** con la semántica de Photoshop: una pila de capas
  recortada al alfa de la capa base.
- **Selecciones** con difuminado real, guardadas como canal alfa, con hormigas
  marchantes, agrandar/encoger morfológico exacto y borde.

### Ergonomía (de Photoshop)

- **Opacidad y flujo separados**: los trazos no se oscurecen a sí mismos al
  solaparse dentro de una misma pincelada.
- **Historial navegable**: haz clic en cualquier punto para volver a él.
- **Texto editable** sobre el lienzo, con la tipografía real y al zoom real;
  la capa sigue siendo texto hasta que la rasterizas a propósito.
- **Transformación libre** con escala, rotación y confirmación con Enter.
- Atajos de teclado con la distribución que ya tienes en los dedos (`F1`).

### Inmediatez (de Paint.NET)

- Arranque instantáneo: es una página, no una aplicación que carga plugins.
- **Vista previa en vivo** en todos los diálogos de filtro, con el retardo
  ajustado al coste real del filtro y al tamaño del área.
- Barra de opciones siempre visible con lo que necesitas de la herramienta activa.

### Texturas y PBR (lo propio)

- **Hacer sin costuras** con dos métodos (fundido envolvente y pliegue en
  espejo) que dejan la costura al nivel del ruido normal de la imagen.
- **Vista de mosaico 3×3** en el panel lateral para ver la repetición mientras
  pintas.
- **Desplazar envolvente** para trabajar la costura a mano.
- **Generadores tileables por construcción**: nubes/fBm, mármol, madera,
  ladrillos, Voronoi, damero, rejilla, ruido y detalle de superficie.
- **Mapas derivados**: normales (Sobel normalizado, tangente, OpenGL/DirectX),
  altura, oclusión ambiental, curvatura, rugosidad y máscara metálica.
- **Exportación del conjunto PBR** completo en un solo diálogo, al disco y/o
  como descarga.

### 66 filtros

`Color y tono` · brillo/contraste, niveles con histograma, curvas con editor
interactivo, exposición, sombras y luces, tono/saturación, vibración, balance
de color, temperatura, mezclador de canales, blanco y negro, desaturar, filtro
fotográfico, mapa de degradado, invertir, umbral con tramado, posterizar, y
cuatro automáticos.

`Desenfoque` gaussiano, de caja, de movimiento, radial, de lente ·
`Enfoque` enfocar, máscara de enfoque · `Estilizar` bordes, repujado, óleo,
pixelar, cristalizar, semitono, viñeteado, resplandor, aberración cromática ·
`Distorsionar` onda, ondas concéntricas, remolino, esferizar, polares ·
`Ruido` añadir, mediana, desparasitar.

### 24 herramientas

Mover · marco rectangular y elíptico · lazo y lazo poligonal · varita mágica ·
recortar · transformar · cuentagotas · bote · degradado (5 tipos) · pincel ·
lápiz · aerógrafo · goma · clonar · sanear · emborronar · desenfocar/enfocar ·
blanquear/ennegrecer · formas (7) · texto · zoom · mano.

---

## Estructura

Todo vive en una sola carpeta, un archivo por área funcional. La idea es que
para arreglar algo sepas de antemano qué archivo abrir, y que al abrirlo esté
allí la lógica entera y no repartida entre diez módulos.

Las herramientas siguen la misma regla y por eso no hay una carpeta `scripts/`:
el servidor, el constructor, el lanzador y las pruebas son cuatro archivos al
lado de la aplicación. Ninguno se sirve por HTTP ni entra en el build web —hay
pruebas que lo vigilan—, y todos son `.js` a secas porque `package.json` declara
`"type": "module"`: la extensión `.mjs` no habría añadido nada.

```
public/
  index.html      esqueleto + sprite de iconos
  style.css       tema, estructura, controles y lienzo         1 500 líneas
  core.js         modelo de imagen y matemáticas de píxel      3 000
  ui.js           primitivas: DOM, avisos, menús, diálogos       800
  tools.js        motor de pincel y las 24 herramientas        3 500
  filters.js      los 66 filtros, su registro y su diálogo     3 000
  platform.js     servidor / escritorio / web: un solo almacén   550
  presets.js      paletas y degradados integrados                150
  io.js           archivos, proyectos y mapas PBR                800
  commands.js     registro de acciones y sus diálogos          1 200
  app.js          vista, paneles, menús, atajos y arranque     2 600
  server.js       servidor HTTP; con --root sirve el build web   850
  build.js        iconos, web estática y release de escritorio   500
  start.js        `npm start`: compila, abre la app y sirve       450
  selftest.js     `npm run check`                                400
workspace/         sólo en localhost
  projects/       proyectos guardados (.json)
  exports/        imágenes y conjuntos PBR exportados
neutralino.config.json   configuración de la ventana de escritorio
```

Cada archivo empieza con el índice de sus secciones, y cada sección lleva una
banda `/* ===== NOMBRE ===== */` para saltar con la búsqueda del editor.

### Por qué en ese orden

Las dependencias van en una sola dirección, sin ciclos:

```
presets.js
core.js  <-  ui.js       <-  tools.js
         <-  platform.js <-  filters.js  <-  io.js  <-  commands.js  <-  app.js
```

`core.js` no importa nada. `ui.js` sólo aporta primitivas, así que las
herramientas y los filtros pueden construir sus controles sin que la interfaz
dependa de ellos. Los paneles y la vista viven arriba del todo, en `app.js`,
porque necesitan verlo todo. Romper esa jerarquía es la forma más rápida de
volver a enredar el proyecto: si un archivo bajo necesita algo de uno alto, lo
correcto es bajar ese algo, no invertir la flecha.

`presets.js` no importa nada tampoco, y por eso lo cargan tanto el navegador
como el servidor: es la única forma de que las paletas sean idénticas en las
tres plataformas.

El servidor está dentro de `public/` como pediste, y las demás herramientas le
hacen compañía. Ninguna se sirve a sí misma: `server.js`, `build.js`,
`start.js` y `selftest.js` están excluidos tanto del servidor de estáticos como
del build web, y hay una prueba por archivo y por vía que lo comprueba —es la
clase de fuga que no se nota hasta que el código del lanzador está publicado en
un dominio.

`build.js` y `start.js` no importan nada de la aplicación y la aplicación no
los importa a ellos: son vecinos, no parte del grafo. El precio de tenerlos ahí
es que entran en `resources.neu` (unos 37 kB sobre 700), a cambio de no
esparcir carpetas por la raíz.

## Decisiones de diseño que importan

**Capas de tamaño completo.** Cada capa posee un lienzo del tamaño del
documento. Cuesta memoria, pero elimina toda una clase de errores (contabilidad
de desplazamientos en cada pincelada, filtro, máscara y transformación) y
convierte la composición en un `drawImage`.

**Historial por rectángulo sucio.** Una pincelada guarda sólo el rectángulo que
tocó, antes y después. Un trazo largo sobre un lienzo de 2048² ocupa ~3 MB en
lugar de 32 MB, y deshacer tarda menos de 2 ms.

**Composición limitada al área sucia.** Repintar una pincelada recompone un
recuadro de 64², no el documento entero: 0,3 ms frente a 6 ms.

**Los trazos van a un lienzo temporal.** No se pinta directamente sobre la capa.
Eso es lo que permite a la vez que la opacidad se aplique una sola vez por
trazo, que el borrado y los modos de fusión se previsualicen bien, y que las
selecciones difuminadas recorten *el resultado*.

**Las máscaras se convierten de luminancia a alfa.** Se dibujan en escala de
grises (como en cualquier editor), pero el recorte de lienzo usa el canal alfa.
La conversión se hace sólo sobre el rectángulo sucio y se cachea por capa.

**Una sola forma de guardar, tres implementaciones.** `platform.js` detecta el
anfitrión al arrancar y deja montado un almacén de proyectos, un escritor de
exportaciones y un «guardar archivo» con la misma firma en los tres casos. El
resto del código —menús, diálogos, exportación PBR— nunca pregunta dónde está
corriendo; sólo rotula los botones con `platform.storageLabel`. Lo que una
plataforma no puede hacer se anuncia con una bandera (`exports.supported`) en
lugar de fallar a mitad de la operación.

**Un solo servidor para dos papeles.** Comprobar en local el build de la web
pedía un hosting estático de mentira, y durante un tiempo eso fue un segundo
servidor que reimplementaba lo mismo: contención de rutas, tabla MIME, índice
de directorio, respaldo a la SPA. Ahora es `server.js --root dist/web`, que
además desactiva la API. Eso último no es cosmético: con la API viva, la página
se creería en localhost y guardaría los proyectos en `workspace/` en vez de en
el navegador, que es justo lo que se quería comprobar. En ese modo el servidor
responde `405` a lo que no sea lectura y usa el `404.html` del build, como haría
GitHub Pages.

**La detección de plataforma no cuesta ni una petición fallida.**
`public/__neutralino_globals.js` es un archivo vacío que existe sólo para que
esa ruta responda 200 en las tres plataformas: en el escritorio Neutralino la
intercepta y devuelve sus globales de verdad, y en los otros dos casos llega el
hueco y no se define nada. El build web, además, se marca a sí mismo con
`GIMPX_STATIC` para saltarse el sondeo de `/api/health`.

**El token nativo se guarda en cuanto llega.** Neutralino entrega `NL_TOKEN`
una única vez y la global se pierde antes de que el editor llegue a usarla —los
módulos ES son diferidos—. `index.html` lo copia a `sessionStorage`
inmediatamente después de pedirlo, que es de donde la biblioteca cliente lo
relee. Sin esa línea el cliente se conecta con `connectToken=undefined`, y su
forma de avisar es reemplazar el `<body>` entero por su página de error: la
ventana aparece en blanco y el fallo parece del editor. Hay una prueba en
`npm run check` que vigila que esa línea siga ahí.

**Los generadores son periódicos, no recortados.** El ruido usa una retícula
con periodo, y los patrones ajustan su tamaño para que quepa un número entero
de repeticiones. Un ladrillo no queda cortado por la mitad en el borde.

## Rendimiento medido

| Operación | 1024² | 2048² |
|---|---|---|
| Composición completa (6 capas con fusión) | ~2 ms | ~6 ms |
| Composición de rectángulo sucio (64²) | 0,3 ms | 0,3 ms |
| Deshacer una pincelada | ~1 ms | ~2 ms |
| Mapa de normales | 161 ms | 588 ms |
| Oclusión ambiental | 495 ms | 1,3 s |
| Hacer sin costuras | 87 ms | ~350 ms |

## API del servidor

Sólo existe en el modo localhost; en la web estática y en el escritorio su
papel lo cubren IndexedDB y el sistema de archivos nativo.

| Método | Ruta | Qué hace |
|---|---|---|
| `GET` | `/api/health` | estado y versión |
| `GET` `POST` | `/api/projects` | listar · crear |
| `GET` `PUT` `DELETE` | `/api/projects/:id` | leer · guardar · borrar |
| `GET` `POST` | `/api/exports` | listar · escribir imágenes en disco |
| `GET` | `/api/palettes` `/api/gradients` | recursos integrados |

Los proyectos son JSON con los bitmaps de cada capa como PNG en base64, así que
un `.gimpx` es autocontenido y legible.

## Compatibilidad

**Navegador:** Chrome, Edge, Firefox y Safari recientes. Requiere `DOMMatrix`,
`Path2D`, `createConicGradient` y modos de fusión de canvas. Exportar a una
carpeta necesita además la API de acceso al sistema de archivos, que hoy sólo
traen Chrome y Edge; en el resto se descargan los archivos.

**Servidor y herramientas:** Node 18 o superior. El editor y el servidor no
tienen ninguna dependencia en tiempo de ejecución; la única de desarrollo es el
CLI de Neutralino, que `npm start` necesita porque compila el escritorio. Si
sólo quieres el editor en localhost, `npm run dev` no toca nada de eso y
funciona en un clon recién hecho aunque no haya red.

**Escritorio:** Windows x64, Linux x64/arm64/armhf y macOS Intel, Apple
Silicon y universal. La ventana usa el webview del sistema (WebView2 en
Windows, WebKitGTK en Linux, WKWebView en macOS), así que el binario pesa unos
3 MB en lugar de arrastrar un navegador entero. `npm run desktop:setup`
descarga el framework y necesita red una sola vez; a partir de ahí todo es
local.

## Licencia

MIT.
