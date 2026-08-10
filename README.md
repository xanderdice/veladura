# Veladura

Editor de imágenes y texturas que corre en **localhost**, **online** y como
**aplicación de escritorio**. Toma el modelo de imagen de **GIMP**, la
ergonomía de **Photoshop** y la inmediatez de **Paint.NET**, y añade lo que
ninguno de los tres trae de serie: un flujo completo de **texturas repetibles
y mapas PBR**.

Una veladura es una capa de pintura translúcida que modifica lo que hay debajo
sin taparlo. Es, más o menos, lo que hace un editor por capas.

El editor es el mismo en los tres sitios: los mismos módulos, las mismas
paletas, los mismos 66 filtros. Lo único que cambia es dónde acaban los
archivos, y de eso se ocupa `platform.js` para que el resto del código nunca
tenga que preguntarlo.

```bash
npm start                # compila el release, abre la app y levanta localhost
npm run dev              # sólo el servidor, sin compilar nada (bucle rápido)
npm run build:web        # dist/web para cualquier hosting estático
npm run check            # autocomprobación: 85 pruebas, sin navegador
```

| | localhost | online | escritorio |
|---|---|---|---|
| Cómo se sirve | `node public/server.js` | archivos estáticos | Neutralino |
| Proyectos | `workspace/projects/` | IndexedDB del navegador | `Documentos/Veladura/projects` |
| Exportar a carpeta | `workspace/exports/` | carpeta que elijas¹ | `Documentos/Veladura/exports` |
| Guardar archivo suelto | descarga | descarga | diálogo nativo |
| Sin conexión | sí | sí (service worker) | sí |

¹ con la API de acceso al sistema de archivos (Chrome y Edge); si no está, se
descargan los archivos.

---

## `npm start`

```bash
npm start
```

Hace, en este orden:

1. **Descarga el framework** de escritorio si falta (sólo la primera vez, y
   necesita red). Si no la hay, avisa y sigue con localhost en lugar de dejarte
   sin nada.
2. **Compila el release**: `dist/veladura/` con los siete binarios y
   `dist/veladura-release.zip`.
3. **Levanta localhost** en <http://127.0.0.1:5173> y espera a que el servidor
   confirme que está escuchando antes de continuar.
4. **Abre la aplicación compilada** — el binario de verdad, no el modo
   desarrollo.

Cerrar la ventana termina el comando y apaga el servidor; Ctrl+C hace lo mismo.
Si el puerto está ocupado lo dice con claridad en lugar de fallar a medias, y
si algo del escritorio falla —sin red, sin binario para tu plataforma, build
roto— avisa y arranca localhost igual.

Opciones: `npm start -- --port 8080 --host 0.0.0.0 --open`, y para saltarse
fases, `--no-build`, `--no-desktop`, `--no-server`.

### Todos los comandos

| Comando | Qué hace |
|---|---|
| `npm start` | compila el escritorio, lo abre y sirve localhost |
| `npm run dev` | sólo `server.js` en el 5173, y abre el navegador |
| `npm run check` | 85 pruebas sin navegador ni dependencias |
| `npm run build` | los tres artefactos: iconos, web y escritorio |
| `npm run build:web` | sólo `dist/web` |
| `npm run web:serve` | sirve `dist/web` en el 5174 sin API, y lo abre |
| `npm run desktop:setup` | descarga el framework Neutralino (una vez, con red) |
| `npm run desktop` | modo desarrollo de Neutralino, sin compilar el release |
| `npm run desktop:build` | sólo compila los siete binarios + el zip |
| `npm run icons` | regenera `public/icon.png` y `public/icon-192.png` |

`public/build.js` acepta además `--out <dir>` para el objetivo web y `--help`.

## Las tres plataformas

### 1 · localhost

```bash
npm run dev                  # servidor solo, abre el navegador
npm start -- --no-desktop    # servidor solo, sin abrir nada
```

Abre <http://127.0.0.1:5173>. Opciones: `--port 8080`, `--host 0.0.0.0`,
`--open`. Es el modo con más capacidades: el servidor guarda proyectos y
escribe exportaciones en `workspace/`, y expone la API JSON de más abajo.

### 2 · online

```bash
npm run build:web        # genera dist/web
npm run web:serve        # el mismo servidor con --root dist/web --no-api, en el 5174
```

`dist/web` es autocontenido y usa rutas relativas, así que funciona igual en la
raíz de un dominio que en `usuario.github.io/veladura/`. Se sube tal cual a
GitHub Pages, Netlify, Cloudflare Pages o un bucket.

Incluye un service worker con la aplicación entera precacheada —una vez
abierta, el editor funciona sin conexión— y un manifiesto que permite
instalarla como aplicación. La versión del service worker es el hash SHA-256
del contenido ya copiado: dos builds idénticos dan la misma versión y cualquier
cambio invalida la caché anterior, sin tocar un número a mano.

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
necesita el `resources.neu` que queda a su lado —los recursos no van embebidos—
y todo va también empaquetado en `dist/veladura-release.zip`.

Compilar desde Windows tiene una pega heredada del framework: los binarios de
Linux y macOS salen sin permiso de ejecución, porque el CLI se salta el `chmod`
cuando el anfitrión es Windows. Quien los reciba necesita `chmod +x <binario>`
una vez. Compilando desde Linux o macOS el permiso ya viene puesto.

El escritorio es la única plataforma con diálogos nativos de guardado, y guarda
el trabajo en `Documentos/Veladura/` en lugar de dentro de la aplicación, para
que siga funcionando cuando se instala en una carpeta de sólo lectura.

---

## Qué trae

### Modelo de imagen (de GIMP)

- **Capas** de tamaño completo con opacidad, **17 modos de fusión** agrupados
  en seis familias, bloqueo total y bloqueo de transparencia.
- **Tres tipos de capa**: ráster, grupo y texto.
- **Grupos** anidables que se componen de forma recursiva, de modo que la
  opacidad y el modo de fusión del grupo se aplican al resultado ya aplanado.
- **Máscaras de capa** en escala de grises: negro oculta, blanco revela, gris
  es semitransparente. Se siembran en blanco, en negro o desde el alfa de la
  propia capa, se pintan con cualquier herramienta y con cualquier filtro, y se
  pueden aplicar, desactivar o descartar.
- **Máscaras de recorte** con la semántica de Photoshop: una pila de capas
  recortada al alfa de la capa base.
- **Selecciones** guardadas como canal alfa, con **cuatro modos de combinación**
  (reemplazar, sumar, restar, intersecar) accesibles con Mayús, Alt y ambos;
  difuminado real, agrandar/encoger morfológico exacto, borde y hormigas
  marchantes.
- **Varita mágica** con distancia RGBA normalizada, tolerancia con rampa
  suave, modo contiguo o global y muestreo de todas las capas.

### Ergonomía (de Photoshop)

- **Opacidad y flujo separados**: los trazos no se oscurecen a sí mismos al
  solaparse dentro de una misma pincelada.
- **Historial navegable** con presupuesto de memoria: haz clic en cualquier
  punto para volver a él.
- **Texto editable** sobre el lienzo, con la tipografía real y al zoom real;
  la capa sigue siendo texto hasta que la rasterizas a propósito.
- **Transformación libre** con escala, rotación y confirmación con Enter.
- Atajos de teclado con la distribución que ya tienes en los dedos (`F1`).

### Inmediatez (de Paint.NET)

- Arranque instantáneo: es una página, no una aplicación que carga plugins.
- **Vista previa en vivo** en todos los diálogos de filtro, con el retardo
  ajustado al coste real del filtro y al tamaño del área.
- Barra de opciones siempre visible con lo que necesitas de la herramienta
  activa.

### Texturas y PBR (lo propio)

- **Hacer sin costuras** con dos métodos (fundido envolvente y pliegue en
  espejo) que dejan la costura al nivel del ruido normal de la imagen.
- **Vista de mosaico 3×3** en el panel lateral para ver la repetición mientras
  pintas.
- **Desplazar envolvente** para trabajar la costura a mano.
- **Nueve generadores**: nubes/plasma, ruido sólido, tablero, rejilla,
  ladrillos, madera, mármol, celdas de Voronoi y destello de lente. Los que se
  basan en ruido —nubes, mármol, Voronoi, ruido sólido— traen una casilla
  *sin costuras* que hace la retícula periódica; los ladrillos ajustan además
  la altura de hilada para que quepa un número entero. Madera, tablero y
  rejilla no la traen todavía.
- **Conjunto PBR de siete mapas**: el albedo, que es la imagen aplanada tal
  cual, y seis derivados de ella — normales (Sobel normalizado, tangente, con
  conmutador OpenGL ↔ DirectX), altura, oclusión ambiental, curvatura,
  rugosidad y máscara metálica.
- **Exportación del conjunto PBR** completo en un solo diálogo, con vista
  previa de cada mapa, resolución elegible hasta 4K, y salida a carpeta y/o
  como archivos sueltos.
- Además: relleno de bordes (dilatar) y quitar iluminación (delight).

### 66 filtros en 8 grupos

| Grupo | Nº | Contenido |
|---|---|---|
| Color y tono | 21 | brillo/contraste, niveles con histograma, curvas con editor interactivo, tono y saturación, balance de color, exposición, vibración, desaturar, invertir, umbral, posterizar, mezclador de canales, blanco y negro, filtro fotográfico, mapa de degradado, sombras y luces, temperatura, y cuatro automáticos (niveles, contraste, balance de blancos, ecualizar) |
| Desenfoque | 5 | gaussiano, de caja, de movimiento, radial, de lente |
| Enfoque | 2 | enfocar, máscara de enfoque |
| Estilizar | 9 | detectar bordes, repujado, óleo, pixelar, cristalizar, semitono, viñeteado, resplandor, aberración cromática |
| Distorsionar | 5 | onda, ondas concéntricas, remolino, esferizar, coordenadas polares |
| Ruido | 3 | añadir, mediana, desparasitar |
| Renderizar | 9 | nubes/plasma, ruido sólido, tablero, rejilla, ladrillos, madera, mármol, Voronoi, destello de lente |
| Textura / PBR | 12 | los seis mapas derivados (normales, altura, AO, curvatura, rugosidad, metálica), OpenGL ↔ DirectX, desplazar, hacer sin costuras, relleno de bordes, quitar iluminación, detalle de superficie |

### 24 herramientas

Mover · marco rectangular y elíptico · lazo y lazo poligonal · varita mágica ·
recortar · transformar · cuentagotas · bote · degradado · pincel · lápiz ·
aerógrafo · goma · clonar · sanear · emborronar · desenfocar/enfocar ·
blanquear/ennegrecer · formas · texto · zoom · mano.

---

## Estructura

Todo vive en una sola carpeta, un archivo por área funcional. La idea es que
para arreglar algo sepas de antemano qué archivo abrir, y que al abrirlo esté
allí la lógica entera y no repartida entre diez módulos.

Las herramientas siguen la misma regla y por eso no hay una carpeta `scripts/`:
el servidor, el constructor, el lanzador y las pruebas son cuatro archivos al
lado de la aplicación. Ninguno se sirve por HTTP ni entra en el build web —hay
pruebas que lo vigilan—, y todos son `.js` a secas porque `package.json`
declara `"type": "module"`: la extensión `.mjs` no habría añadido nada.

```
public/
  index.html      esqueleto + sprite de iconos                    200 líneas
  style.css       tema, estructura, controles y lienzo          1 500
  core.js         modelo de imagen y matemáticas de píxel       3 000
  ui.js           primitivas: DOM, avisos, menús, diálogos        800
  tools.js        motor de pincel y las 24 herramientas         3 500
  filters.js      los 66 filtros, su registro y su diálogo      3 000
  platform.js     servidor / escritorio / web: un solo almacén    650
  presets.js      paletas y degradados integrados                 170
  io.js           archivos, proyectos y mapas PBR                 780
  commands.js     registro de acciones y sus diálogos           1 200
  app.js          vista, paneles, menús, atajos y arranque      2 600

  server.js       servidor HTTP; con --root sirve el build web    760
  build.js        iconos, web estática y release de escritorio    560
  start.js        `npm start`: compila, abre la app y sirve        490
  selftest.js     `npm run check`                                 470

  manifest.webmanifest   para instalarla como aplicación
  icon.png · icon-192.png    generados por `npm run icons`
  __neutralino_globals.js    hueco para la detección de escritorio
  neutralino.js · .d.ts      biblioteca cliente (descargada, ignorada por git)

workspace/         sólo en localhost
  projects/       proyectos guardados (.json)
  exports/        imágenes y conjuntos PBR exportados
dist/             artefactos: web/ y veladura/ (ignorado por git)
bin/              binarios del framework (descargados, ignorado por git)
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
recuadro de 64², no el documento entero: 0,3 ms frente a 6 ms. Los lienzos
temporales salen de un pool para no pedirle memoria al navegador en cada dab.

**Los trazos van a un lienzo temporal.** No se pinta directamente sobre la capa.
Eso es lo que permite a la vez que la opacidad se aplique una sola vez por
trazo, que el borrado y los modos de fusión se previsualicen bien, y que las
selecciones difuminadas recorten *el resultado*.

**Las máscaras se convierten de luminancia a alfa.** Se dibujan en escala de
grises (como en cualquier editor), pero el recorte de lienzo usa el canal alfa.
La conversión se hace sólo sobre el rectángulo sucio y se cachea por capa.

**Las selecciones viven en el canal alfa.** El RGB se queda en blanco, así que
recortar por la selección es un único `destination-in` en vez de una pasada
por píxel. La lectura del alfa se cachea porque las herramientas de retoque la
consultan una vez por dab.

**Los generadores de ruido son periódicos, no recortados.** El fBm toma un
periodo y envuelve la retícula, de modo que nubes, mármol, Voronoi y ruido
sólido empalman consigo mismos en vez de cortarse. Los ladrillos van más allá y
ajustan la altura de hilada para que quepa un número entero: un ladrillo no
queda partido por la mitad en el borde.

**Una sola forma de guardar, tres implementaciones.** `platform.js` detecta el
anfitrión al arrancar y deja montado un almacén de proyectos, un escritor de
exportaciones y un «guardar archivo» con la misma firma en los tres casos. El
resto del código —menús, diálogos, exportación PBR— no reimplementa nada por
plataforma: escribir y guardar pasan siempre por `platform`, y lo único que
mira `platform.id` son tres rótulos de casilla (en el escritorio pone «guardar
como archivo…», en el navegador «descargar»). Lo que una plataforma no puede
hacer se anuncia con una bandera (`exports.supported`) en lugar de fallar a
mitad de la operación. Los identificadores de proyecto se
generan con el mismo `slugify` que el servidor, así que un nombre da el mismo
id en las tres.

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
`public/__neutralino_globals.js` es un archivo que no define nada y existe sólo
para que esa ruta responda 200 en las tres plataformas: en el escritorio
Neutralino la intercepta y devuelve sus globales de verdad, y en los otros dos
casos llega el hueco. El build web, además, se marca a sí mismo para saltarse
el sondeo de `/api/health`.

**El token nativo se guarda en cuanto llega.** Neutralino entrega `NL_TOKEN`
una única vez y la global se pierde antes de que el editor llegue a usarla —los
módulos ES son diferidos—. `index.html` lo copia a `sessionStorage`
inmediatamente después de pedirlo, que es de donde la biblioteca cliente lo
relee. Sin esa línea el cliente se conecta con `connectToken=undefined`, y su
forma de avisar es reemplazar el `<body>` entero por su página de error: la
ventana aparece en blanco y el fallo parece del editor. Hay una prueba que
vigila que esa línea siga ahí.

**El lanzador habla con el servidor por IPC, no leyendo su salida.** En Windows
no se pueden entregar señales a un proceso hijo —`kill` es siempre
`TerminateProcess`— así que sin un canal no habría forma de saber que el
servidor está escuchando, ni de distinguir «puerto ocupado» de cualquier otro
fallo, ni de pedir un cierre ordenado. Por lo mismo, los hijos se lanzan
`detached` en POSIX (para poder matar el grupo entero) y **no** en Windows,
donde eso los sacaría del Job Object que garantiza que no queden huérfanos.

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
un `.veladura` es autocontenido y legible. El cuerpo de una petición está
limitado a 256 MB, y las exportaciones sólo aceptan data URLs de PNG, JPEG o
WebP.

## Autocomprobación

```bash
npm run check
```

85 pruebas, sin navegador y sin dependencias. Arranca un servidor de verdad en
un puerto libre y comprueba: el servido de estáticos y sus tipos MIME; que las
cuatro herramientas de Node no se descarguen ni con el nombre escapado ni en
mayúsculas; cinco intentos de salirse del directorio; que las paletas de la API
y las del navegador no puedan divergir; el ciclo completo de proyectos y
exportaciones contra el disco; un build web real, con sus archivos obligatorios,
sus exclusiones y su service worker; el modo de hosting estático; tres
invariantes de la configuración de escritorio; y el contrato IPC del que depende
`npm start`.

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
