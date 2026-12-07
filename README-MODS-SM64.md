# Atlas de colores original de Super Mario 64

El editor usa `public/assets/vertexColors_area1.png`, el atlas al que apunta el material `vertexColors` del OBJ original. `vertexColors_area1_samples.json` guarda muestras de los triángulos con ese material de los grupos `Mesh2_VC` y `Mesh0_VC`: normal, UV y color del texel.

## Transferencia de sombras a las letras editables

- Cada triángulo del bisel consulta el atlas original con una UV constante por cara, como en el OBJ.
- Las normales generadas por el editor se transforman antes de compararlas: primero se aplica la inclinación global del logo, después la rotación individual y la escala de la letra. Esto pone las normales en el mismo sistema de coordenadas que las muestras del OBJ (cuyo plano ya está inclinado).
- La búsqueda limita más el intervalo de tono para no mezclar muestras de colores vecinos y da más peso a la orientación de la cara al escoger la sombra.
- El bisel sigue usando `MeshBasicMaterial`: los tonos proceden del atlas y no se vuelven a iluminar con las luces de Three.js.

## Límites conocidos

La topología generada por el editor no coincide triángulo a triángulo con el OBJ original. Por ello, la transferencia todavía se hace por tono y normal de cara; es mucho más cercana al sombreado del modelo de referencia, pero no garantiza una coincidencia exacta de cada sombra. La textura de madera y el material de `64` no se modifican.

## Exportación 3D para mods

El botón **Descargar modelo 3D (.glb)** exporta la geometría actualmente visible y empaqueta dentro del GLB sus materiales y texturas. Es un archivo de intercambio para abrir en Blender; no es una ROM ni código F3D listo para insertar.

Flujo recomendado:

1. Descarga el GLB desde el editor.
2. En Blender, importa el archivo mediante **File → Import → glTF 2.0**. Comprueba orientación y escala y ajusta el modelo a las necesidades del nivel.
3. Instala y activa [Fast64](https://github.com/Fast-64/fast64). Fast64 trabaja con materiales F3D: crea los materiales F3D para las mallas (o convierte los materiales cuando corresponda). Un material Principled/estándar normal de Blender no basta para exportar.
4. En la vista 3D, abre el panel Fast64 y usa **SM64 Geolayout Exporter** para exportar a C. Para un objeto personalizado usa el tipo de datos Actor Data y un grupo/carpeta/geolayout únicos.
5. Integra los archivos C/headers que genere Fast64 en el proyecto decompilado de SM64 y registra/carga el geolayout en el nivel correspondiente.

Documentación: [Fast64](https://github.com/Fast-64/fast64) · [Guía de objeto personalizado para SM64 decomp](https://sm64decomp.tenry.net/wiki/index.php/Custom_object).

**Nota:** esta exportación prepara el modelo para el paso de Blender/Fast64. No reemplaza automáticamente el logo de la pantalla de título: esa sustitución requiere integrar el modelo y su geolayout/display list en el código de la escena Intro del proyecto SM64.

## Ejecutar

```bash
npm install
npm run dev
```
