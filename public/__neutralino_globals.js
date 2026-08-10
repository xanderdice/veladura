/**
 * Veladura — hueco para las globales de Neutralino
 *
 * Neutralino no inyecta sus globales (`NL_PORT`, `NL_TOKEN`, `NL_OS`…) en el
 * HTML: las sirve en la ruta virtual `/__neutralino_globals.js`, que la página
 * tiene que pedir explícitamente. Como el editor también corre sin Neutralino,
 * `index.html` carga siempre este archivo:
 *
 *   en el escritorio  Neutralino intercepta la ruta y devuelve las globales de
 *                     verdad, así que este archivo nunca llega al navegador;
 *   en localhost y    llega este hueco, que no define nada, y `platform.js`
 *   en la web         concluye que no hay escritorio detrás.
 *
 * Gracias a eso la detección de plataforma no cuesta ni una petición fallida
 * ni un error en la consola en ninguno de los tres casos. No lo borres.
 */
