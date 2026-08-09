# GIMPX

Editor de imágenes y texturas que corre en `localhost`. Toma el modelo de
imagen de **GIMP**, la ergonomía de **Photoshop** y la inmediatez de
**Paint.NET**, y añade lo que ninguno de los tres trae de serie: un flujo
completo de **texturas repetibles y mapas PBR**.

Sin dependencias, sin instalación, sin nube: `npm start` y a trabajar.

```bash
npm start
```

Abre <http://127.0.0.1:5173>. Opciones: `--port 8080`, `--host 0.0.0.0`, `--open`.

```bash
npm run check    # autocomprobación del servidor (38 pruebas, sin navegador)
```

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

```
public/
  index.html      esqueleto + sprite de iconos
  style.css       tema, estructura, controles y lienzo         1 500 líneas
  core.js         modelo de imagen y matemáticas de píxel      3 000
  ui.js           primitivas: DOM, avisos, menús, diálogos       800
  tools.js        motor de pincel y las 24 herramientas        3 500
  filters.js      los 66 filtros, su registro y su diálogo     3 000
  io.js           API, archivos, proyectos y mapas PBR           800
  commands.js     registro de acciones y sus diálogos          1 200
  app.js          vista, paneles, menús, atajos y arranque     2 600
  server.js       servidor HTTP completo (Node, sin deps)      1 000
  selftest.js     `npm run check`                                250
workspace/
  projects/       proyectos guardados (.json)
  exports/        imágenes y conjuntos PBR exportados
```

Cada archivo empieza con el índice de sus secciones, y cada sección lleva una
banda `/* ===== NOMBRE ===== */` para saltar con la búsqueda del editor.

### Por qué en ese orden

Las dependencias van en una sola dirección, sin ciclos:

```
core.js  <-  ui.js  <-  tools.js
                    <-  filters.js  <-  io.js  <-  commands.js  <-  app.js
```

`core.js` no importa nada. `ui.js` sólo aporta primitivas, así que las
herramientas y los filtros pueden construir sus controles sin que la interfaz
dependa de ellos. Los paneles y la vista viven arriba del todo, en `app.js`,
porque necesitan verlo todo. Romper esa jerarquía es la forma más rápida de
volver a enredar el proyecto: si un archivo bajo necesita algo de uno alto, lo
correcto es bajar ese algo, no invertir la flecha.

El servidor está dentro de `public/` como pediste; no se sirve a sí mismo
(`server.js` y `selftest.js` están excluidos del servidor de estáticos).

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

Chrome, Edge, Firefox y Safari recientes. Requiere `DOMMatrix`,
`Path2D`, `createConicGradient` y modos de fusión de canvas. Node 18 o superior
para el servidor.

## Licencia

MIT.
