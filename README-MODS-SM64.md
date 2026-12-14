# Atlas de colores original de Super Mario 64

El editor usa `public/assets/vertexColors_area1.png`, el atlas al que apunta el material `vertexColors` del OBJ original. `vertexColors_area1_samples.json` guarda muestras de los triángulos con ese material de los grupos `Mesh2_VC` y `Mesh0_VC`: normal, UV y color del texel.

## Transferencia de sombras a las letras editables

- Cada triángulo del bisel consulta el atlas original con una UV constante por cara, como en el OBJ.
- Las normales generadas por el editor se transforman antes de compararlas: primero se aplica la inclinación global del logo, después la rotación individual y la escala de la letra. Esto pone las normales en el mismo sistema de coordenadas que las muestras del OBJ (cuyo plano ya está inclinado).
- La búsqueda limita más el intervalo de tono para no mezclar muestras de colores vecinos y da más peso a la orientación de la cara al escoger la sombra.
- El bisel sigue usando `MeshBasicMaterial`: los tonos proceden del atlas y no se vuelven a iluminar con las luces de Three.js.

## Límites conocidos

La topología generada por el editor no coincide triángulo a triángulo con el OBJ original. Por ello, la transferencia todavía se hace por tono y normal de cara; es mucho más cercana al sombreado del modelo de referencia, pero no garantiza una coincidencia exacta de cada sombra. La textura de madera y el material de `64` no se modifican.

## Exportación nativa para Nintendo 64 real (Fast3D `.inc.c`)

El botón **🕹️ Exportar Fast3D (.inc.c) N64 real** genera directamente las Display Lists en C nativas de Nintendo 64 (`intro_seg7_dl_07008EA0`, `intro_seg7_dl_07009E38`, `intro_seg7_dl_0700ADC0` y `intro_seg7_dl_logo`) **sin pasar por Blender ni Fast64**:

- **100% compatible con hardware original N64 (microcódigo F3D)**:
  - Caché RSP estrictamente `≤ 16` vértices por cada `gsSPVertex`.
  - Coordenadas enteras `s16` en el espacio exacto de `levels/intro/leveldata.c` (`× 1000`).
  - UVs en punto fijo `S10.5` para las texturas integradas `intro_seg7_texture_0` (madera 32×32 RGBA16) e `intro_seg7_texture_1` (cara 32×32 RGBA16), sin ocupar RAM adicional de texturas.
  - Iluminación y colores por vértice horneados (`G_LIGHTING` desactivado, idéntico a la ROM original).
  - Sin tapa trasera y con orientación CCW estricta para `G_CULL_BACK`.
- **Compatible tanto con `n64decomp/sm64` (F3D) como con HackerSM64 / UltraSM64 / SM64EX (F3DEX2)**.

### Cómo compilarlo para Nintendo 64 real (`n64decomp/sm64`)

1. Pulsa **🕹️ Exportar Fast3D (.inc.c) N64 real** y guarda el archivo como `levels/intro/custom_logo.inc.c` dentro de tu clon de [n64decomp/sm64](https://github.com/n64decomp/sm64).
2. Abre `levels/intro/leveldata.c`:
   - Mantén intactas `intro_seg7_texture_0` e `intro_seg7_texture_1`.
   - En la rama `#else` (US/EU/JP), elimina los antiguos `intro_seg7_vertex_07000000..07007DF0` y sustituye las 4 Display Lists antiguas (`intro_seg7_dl_07008EA0`, `07009E38`, `0700ADC0`, `intro_seg7_dl_logo`) por:
     ```c
     #include "levels/intro/custom_logo.inc.c"
     ```
3. Compila la ROM para hardware real:
   ```sh
   make VERSION=us -j4
   ```
4. Carga `build/us/sm64.us.z64` en tu EverDrive 64 / SummerCart64 (o en el emulador cycle-accurate Ares).

## Exportación 3D para Blender (`.glb`, opcional)

El botón **.glb** sigue disponible si prefieres llevar el modelo a Blender / Fast64 para usarlo como objeto en un nivel personalizado.

## Ejecutar

```bash
npm install
npm run dev
```
