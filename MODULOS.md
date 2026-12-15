# Radar de Scouting · Actualización modular

## Instalación en GitHub Pages

1. Descomprimí el ZIP. En la carpeta donde ya está `index.html`, reemplazá `app.js`, `compare.js`, `profile.js` y `shortlist.js`.
2. Copiá ahí mismo la carpeta `modules/` completa. Respetá las minúsculas y la estructura de directorios.
3. Conservá `index.html`, `presets.js`, `flags.js`, `xlsx-worker.js`, las banderas y `vendor/` del sitio existente. El lector de Excel usa `vendor/xlsx.full.min.js` y el PDF usa `vendor/jspdf.umd.min.js`.
4. Publicá todos los cambios juntos. Al terminar el despliegue, recargá la página con Ctrl + F5.

La guía y la prueba de mantenimiento son opcionales. La página sigue usando ES modules directamente, sin compilación. Para probar localmente, usá un servidor HTTP desde la raíz del sitio. Abrir el HTML con doble clic puede bloquear los módulos.

## Dónde editar cada parte

| Función | Archivo dentro de modules/ |
|---|---|
| Datos compartidos e identificadores | state.js |
| Coordinación de actualizaciones de pantalla | views.js |
| Interfaz principal y pestañas | main-view.js |
| Barra lateral y selección de jugador | sidebar.js |
| Controles HTML, elementos SVG y ajuste del texto | dom.js |
| Carga de tablas y equivalencias de columnas | workbook.js |
| Conversión de números y decimales | numbers.js |
| Grupo de comparación y selección válida | filters.js |
| Nombres, nacionalidad y orden del selector | players.js |
| Percentiles, minutos, rankings y distribuciones | statistics.js |
| Panel de ranking e histograma | ranking.js |
| Editor de categorías y métricas | categories.js |
| Colores de categorías y de percentiles | colors.js |
| Importación y exportación JSON | configuration.js |
| Radios, ángulos y sectores | geometry.js |
| Rueda SVG, escudo, conectores y mediana | radar.js |
| Encabezado, leyendas y nombres de estadísticas | header.js |
| Fotos, banderas y conversión de imágenes | media.js |
| Composición del PNG y formatos para redes | export.js |
| Tipografías incrustadas y licencias | fonts.js |
| Listas de seguimiento, persistencia y estados | shortlist-store.js |

## Mantenimiento

El punto de entrada `app.js` conecta las vistas y conserva las exportaciones públicas anteriores. Cada pestaña importa directamente sus dependencias. Para agregar una pestaña, registrá su vista en `modules/main-view.js` y su botón en `renderModeTabs` de `compare.js`. Evitá importar `app.js` desde otro módulo.

El perfil construye un índice de percentiles para cada clasificación. El índice se descarta al terminar el cálculo. Los empates, los valores faltantes y las métricas invertidas siguen la regla de la rueda.

## Verificación

Desde la raíz del sitio actualizado, con Node.js 24, ejecutá `node tests/modulos.mjs` para comprobar las dependencias y comparar el índice con el cálculo individual. El sitio publicado funciona sin Node.

Después de publicar, probá la carga de Excel, un preset propio, un jugador con foto y escudo, los tres PNG, el PDF comparativo y la exportación de seguimiento. Si la página queda en blanco, verificá que la ruta de cada archivo coincida con la del ZIP.
