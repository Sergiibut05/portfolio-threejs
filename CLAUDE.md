# Portfolio 3D Animal Crossing - Arquitectura & Estándares

## Descripción del Proyecto

Portfolio 3D interactivo con **Three.js** + **Rapier3D**, inspirado en **Animal Crossing**. El objetivo es crear una experiencia lo más óptima posible en rendimiento, calidad visual y experiencia de usuario.

## Arquitectura Core

### Experience Singleton Pattern
```javascript
// src/Experience/Experience.js
class Experience {
  constructor(canvas) {
    if (instance) return instance;
    instance = this;
    // Orchestrates: Debug, Quality, Sizes, Time, Scene, Resources, Camera, Renderer, World
  }
}
```

El `Experience` es el singleton central que orquesta todos los componentes. Todos los sub-sistemas se comunican a través de él.

### Componentes Base

1. **Time (src/Experience/Utils/Time.js)**
   - Global ticker usando `requestAnimationFrame`
   - Emite eventos 'tick' a ~60 FPS
   - Sincroniza física, animaciones y render

2. **Sizes (src/Experience/Utils/Sizes.js)**
   - Maneja redimensionamiento responsivo
   - Recalcula aspect ratio de cámara
   - Emite 'resize' para reescalado de canvas

3. **Quality (src/Experience/Utils/Quality.js)**
   - Dos niveles fijos, Alta (0) y Baja (1): por user agent la primera vez, luego lo que elija el usuario (localStorage)
   - Los getters deciden sombras, AO, FXAA, tilt-shift, hierba, follaje… Cambiar de nivel en caliente emite 'change' y Renderer reconstruye el pipeline
   - `pixelRatio` incluye la escala de la resolución dinámica (`Utils/DynamicResolution.js`); `devicePixelRatio` es el del dispositivo (decide FXAA)

4. **Resources (src/Experience/Utils/Resources.js)**
   - Carga asíncrona de modelos glTF (.glb, .gltf)
   - Draco para la escena estática; Meshopt para personaje y perro (comprime también las animaciones). Convertir con `npx gltf-transform resample` + `npx gltf-transform meshopt --level high` **desde el `-draco.glb` en uso**: los `.glb` sin comprimir de `static/` no siempre son la versión actual (el de `human/` es un Mixamo antiguo)
   - Tracking de progreso para loading bar

5. **Renderer (src/Experience/Renderer.js)**
   - WebGPURenderer (three r187; cae solo a su backend WebGL2 si no hay WebGPU)
   - `?webgl` en la URL fuerza el backend WebGL2 (para diagnosticar en una máquina concreta).
   - Pipeline: pase de escena con MRT (color + aoMask + normal) → GTAO + denoise (solo Alta) → outline (solo con selección) → bloom (solo si hay una fuente en pantalla, ver `addBloomSource`) → tilt-shift → grade → FXAA → iris
   - Resolución dinámica: baja el pixelRatio si la mediana del frame pasa de 45 fps y lo recupera cuando puede

6. **Camera (src/Experience/Camera.js)**
   - PerspectiveCamera con controles
   - Sigue el personaje del jugador
   - Frustum culling automático

## Iluminación: una sola luz

La escena solo contiene el **sol** (DirectionalLight, para su shadow map). Ambiental, hemisférica y las PointLights (hoguera, lámpara del interior) siguen existiendo y animándose como datos, fuera del grafo de escena. Los materiales las evalúan en su propio shader:

- **Props estilizados**: `createStylizedPropNodeMaterial` (sombra por N·L + sombra proyectada, estilo Bruno Simon).
- **Todo lo demás iluminado** (suelo, bordes, follaje, flores, personaje, perro, marcador…): `applyDefaultLighting(material)` o `toDefaultLitMaterial(old)` de `World/scene/DefaultLighting.js`. Reproduce el Lambert de three término a término (validado con capturas a semilla fija: igual dentro del ruido).
- **Césped** (suelo con máscara, bordes y matas de Grass.js): `applyDefaultLighting(material, { lawn })` añade `lawnLighting` (brillo hacia el sol, luz rasante, sombra fría). Todas las superficies de césped deben pasar el mismo valor o las matas dejan de fundirse con el suelo. La paleta se hornea una vez (`Floor._bakeGrassPalette`) y la leen suelo, bordes y matas.
- **Cartas planas apiladas** (hojas de los árboles): `applyCardLighting`, el mismo modelo calculado por vértice.
- **Un material iluminado nuevo DEBE pasar por uno de ellos.** Un Lambert/Standard sin ellos solo recibiría el sol y saldría oscuro.
- Una PointLight nueva: `adoptPointLight(light)` (máx. 4 a la vez, y ya están las 4: hoguera, lámpara del interior y dos de las guirnaldas).

## Campo de béisbol

`baseball-pitch-compressed.glb` lleva el color a 2048 en KTX2 ETC1S (`KHR_texture_basisu`): 2,7 MB de GPU en móvil (ETC2) y 5,3 en escritorio (BC7), frente a los 85 del WebP a 4096. A 1024 los bordes de la tierra se ven borrosos de cerca. Sin mapa de normales: el material no lo lee. El `baseball-pitch.glb` es la fuente y conserva los dos a 4096; si se vuelve a exportar, repetir la conversión (paquete npm `ktx2-encoder`, `isUASTC: false`, `qualityLevel: 255`, con mipmaps y sRGB). Antes de meter una textura, mirar sus PÍXELES, no los KB: un WebP de 116 KB eran 85 MB en la gráfica.

## Caché en Vercel

`my-portfolio/vercel.json`: `/assets/*` (lo que Vite genera con huella en el nombre) se guarda un año. Modelos, texturas, sonidos y demás de `static/` NO llevan huella y conservan el mismo nombre al cambiar: se quedan revalidando en cada visita (304, sin volver a bajar). No ampliarles la regla sin renombrar los archivos al cambiarlos, o quien ya entró vería el modelo viejo con el código nuevo.

## Paredes invisibles

Salen de `Collaiders.glb`; las que le faltan van como cajas en `EXTRA_WALLS` (`PatioScene.js`), para que no se pierdan al reexportarlo. La valla que se ve (`fence_instances.json`) no tiene colisión propia.

## Curvatura de planeta (Petit Planet)

`World/scene/CurvedWorld.js` baja cada vértice `k·|xz − jugador|²` (k = 1/2R, R = 60 m, slider en `#debug`). Es un parche de `NodeMaterial.setupPosition` (y de los sprites, la culling y `renderer.render`), así que todo material de la escena del mundo se curva solo, sombras incluidas. La física sigue plana.

- Material que NO debe curvarse (cielo, fondos lejanos): `material.flatWorld = true`.
- Material con `vertexNode` propio: restar `curveDrop(world.xz)` a mano (ver WindLines).
- La curva mueve VÉRTICES: un polígono plano grande queda como cuerda bajo la curva y se hunde bajo el suelo (k·L²/4 en mitad de una arista de L m). Calcomanías de suelo y agua: `tessellateForCurve(geo, maxArista, matrixWorld)` (campo de béisbol y su borde a 1 m, río a 2 m, 0,9 donde hay olas). El aura del área social es un anillo de 5 m de ancho y necesita sus 12 divisiones radiales por lo mismo.
- CPU que proyecta un punto 3D a pantalla: `bendPoint(v)` antes de `.project()`. Clic con ratón: `intersectCurved(raycaster, objetos)`.
- En el fragment, `positionLocal` y `positionWorld` llegan YA curvados (son varyings con el valor final del vertex). Un efecto que dependa de la forma (la altura dentro de la llama de Fire, el ruido de la corteza, el patrón del balón) debe leer `positionGeometry` o un `varying()` propio construido desde ella; si no, se desliza o desaparece al moverse el jugador. Por lo mismo, las PointLights se curvan en el shader (`DefaultLighting`).
- Las otras escenas (preloader, retratos) se dibujan planas: k se fija por escena en cada `render()`.
- `setCurveFlatten(0..1)` aplana el planeta un rato, DE GOLPE: llamarlo solo con el iris cerrado (pantalla en negro); con transición suave se veía la isla desdoblarse. El frisbee (`setWorldFlattened`) lo pone a 0,75 durante toda la sesión (R efectivo ~240 m): a R = 60 su objetivo a 30–40 m y la flecha quedaban bajo el horizonte. Una cámara que sigue algo lejano debe mirar a `bendPoint(objetivo)`, donde se dibuja (ver `updateFrisbeeFlight`).
- `curveK` y `curveOrigin` van en `renderGroup`. En el grupo por objeto, three (`NodeMaterialObserver`) no vuelve a subir los uniforms de un objeto quieto cuyo material no tiene nodos propios (un `MeshBasicMaterial` liso): la cueva negra del río se quedaba con la curva del primer fotograma en que se dibujó (hundida bajo su arco, o flotando como un bloque negro sobre los árboles).
- Ocultación tras el horizonte: en el render principal (no en sombras), un objeto suelto no se dibuja si el suelo curvado tapa su parte de arriba. El suelo es una rejilla de 2 m con la altura MÍNIMA del terreno (`addHorizonGround`, desde Floor y River). Todo error lleva a dibujar de más. La hierba no se beneficia: sus límites cubren la isla. Los árboles van por trozos de 48 m: el frustum descarta trozos, el horizonte casi nunca (son grandes). Contador en `#debug`.

## Agua: río y mar

Una sola malla (`scene/River.js`) para el río y el mar. `TSL/StylizedWaterShader.js` la pinta según la profundidad; `TSL/SeaWaves.js` la MUEVE en el vertex: el nivel sube por la arena (`uWaveRun`, hasta z ≈ 48,4) y baja, y las crestas llegan del sur. La espuma de la orilla sigue sola a la línea de agua. `#debug` «Olas y brillo».

- Todo lo del mar se desvanece hacia la desembocadura (`open`, al oeste de x ≈ −20): el río no sube ni baja y no hay costura. Lo que se añada al mar, multiplicado por `sea.x` (playa) o `sea.w` (mar).
- Los acantilados solo reciben un 30 % de la subida. La arena mojada (`uWetTop`) llega hasta donde llega la ola: si cambia `uWaveRun`, cambiarla.
- Brillo de noche (`uNight`, sigue a `skyNightFactor`): se suma DESPUÉS del tinte de noche y no pasa de 1, así que no enciende el bloom. En el río, un tercio.
- El ruido es `softNoise` (1 lectura), no `snoise` (4, el mismo valor).
- `falloff(desde, hasta, x)` va de MAYOR a menor; al revés no avisa y anula el efecto.

## Cielo nocturno

- La cámara normal nunca mira por encima del horizonte (el borde superior de la pantalla queda a −2,2°): el cielo que se ve andando es la parte de la cúpula por DEBAJO de y = 0, que asoma por la curvatura. Por eso el campo de estrellas baja hasta `uStarFloor` (0,42, seno del ángulo; `#debug` «Hasta dónde bajan») y todos los desvanecidos se miden desde ahí. Con `uBigStarCells` = 6 una fila de estrellas grandes cae a 4–11° bajo el horizonte, entre el borde de la pantalla y las copas.
- Nubes solo de día: se multiplican por `1 − smoothstep(0,1, 0,5, skyNightFactor)`.

- Nada salta: el giro de las estrellas (0,15 vueltas al día) se cuenta desde medianoche y vuelve a cero a mediodía, sin estrellas (con `t` a secas todo el campo saltaba 54° a medianoche). Lo que dependa de la altura de una estrella va con `smoothstep`, nunca `step`: la altura cambia al girar.
- Cambiar la hora a la vista del jugador: `environment.glideTo(hora, ciclo)` (salida del juego de la playa). Asignar `timeOfDay` a mano solo con el iris cerrado, y `finishGlide()` antes.

## Guirnaldas de la hoguera y poste de señales

`World/StringLights.js` (`#debug` «Guirnaldas»): cuatro postes y cinco tiras de bombillas en 3 draws (madera y cable, bombillas, halos). `World/SignPost.js`: dos carteles de tres flechas, junto a la casa y en el cruce antes del puente, 2 draws para los dos (madera, letras).

- **Madera**: tiene que ser la de vallas y farolas. `scene/PropParts.js` saca la viga vertical de `post.glb` con sus uv (`lampPostBeam`) y da los uv del atlas para lo demás (`ATLAS`); material `createStylizedPropNodeMaterial`. Los postes redondos con colores propios no gustaron.
- Postes en la línea entre tierra y hierba (más adentro parecían puestos en medio), sin tocar copas ni caminos. Atados a 2,55–2,6 m y colgando hasta ~2,1 m: a 3 m se salen por arriba del plano normal. Ninguna tira al sur: cruzaría la cara del personaje. A troncos no: las copas empiezan a ~1 m.
- Se encienden con las farolas (`lampFactor`), una detrás de otra según `STRANDS`.
- La brisa es un seno en el vertex. Cable, casquillo, bombilla y halo llevan el mismo atributo `sway`; si uno no lo lleva, se separan. Los postes llevan `w = -1`: así reciben GTAO y los cables no.
- Carteles (`POSTS`): uno solo con cinco flechas quedaba demasiado grande y cargado; tres por cartel, poste de 1,66 m. Cada flecha gira hacia su destino solo hasta donde se lee desde la cámara normal (`turn`). Los nombres salen de i18n y se pintan en un canvas que solo da cobertura (blanco sobre negro); se repinta al cambiar de idioma.
- Ambos esperan a `postModel` y `tinyAtlas` (llegan tarde). Sus colliders están excluidos del brazo de la cámara orbital en `Camera._orbitFilter`: un poste nuevo hay que añadirlo ahí.

## Playa

Franja andable x −12,1..13,5 · z 35,1..49,1. El centro (x −5..7, z 38,5..45) es del voleibol: vacío, y nada alto al sur, por donde mira su cámara.

- **Suelo físico** (`scene/BeachGround.js`): la losa de `Collaiders.glb` es plana y los pies se hundían hasta 34 cm en la duna. Se recorta bajo la playa (`RECT`) y se pone una rejilla que sigue a `floor.heightAt` (el suelo DIBUJADO; desde fuera, `world.groundHeightAt(x, z)`), 1,25 cm por debajo como en el resto de la isla. Si cambia el suelo de la playa, se adapta sola. Un collider que sea suelo lleva `userData.walkable`, o `suspendCollidersIn` lo apaga y el jugador cae.
- Cuesta abajo el paso pide la bajada de la arena (`Character._downhillStep`): pidiendo 0 iba a saltitos. `teleportTo` lo posa en el acto (`_landNow`, barrido de la cápsula hacia abajo): la caída necesita el movimiento libre y quedaba colgado 15 cm mientras se abría el iris. Con `settleMargin` 0 se queda a la altura exacta que se pide (asientos, campo de frisbee). Si no hay suelo a mano, cae con `_settling`. Huellas y sombra de mancha se inclinan con el suelo.
- **Orilla** (`BeachFinds.js`, formas en `scene/SeaShells.js`): la lista `FINDS` manda; en grupitos con huecos. Un draw con sus sombras de contacto, antes que el agua. Los troncos no chocan.
- **Castillo** (`scene/SandCastle.js`): el volumen va pintado (`aOpen`, horneado al cargar), porque de noche casi toda la luz es ambiental y las caras se igualaban. Bandera, puerta y estrella se colocan sobre la geometría: comprobarlas si se reexporta `beach-things.glb`.
- **Cangrejos** (`Crabs.js`): un `SkinnedMesh` para los tres. Un estado solo mueve metas de muelles (`CHANNELS`), nunca la pose: así cualquiera corta a otro sin saltos. No esquivan objetos: sus zonas (`LEFT`, `RIGHT`) deben quedar despejadas.
- **Botella** (`BeachBottle.js`, `ui/BottleModal.js`): `_waterAt` repite en CPU el `level` de `TSL/SeaWaves.js`; si cambia uno, cambiar el otro. Cada nota (`game.bottle.notes`) cuenta algo que existe en el mundo: si se quita, quitar su nota.
- **Antorchas**: ver «Fuego y antorchas».

## Fuego y antorchas

Vienen de una crítica de Bruno Simon: el brillo blanco de la hoguera no pegaba con este mundo. **Nada blanco**, ni borde claro, y **nada de ruido que se coma la llama**: un agujero se lee como un huevo vacío. Para la hoguera se probaron y descartaron: lágrimas 3D sólidas (plástico), un dibujo en una carta que mira a la cámara (un PNG pegado), bultos fundidos por raymarching (otra vez plástico) y telas concéntricas de lenguas («coronas»).

- **Hoguera** (`Fire.js` + `TSL/FlameNodes.js`): la de Petit Planet, de un vídeo del usuario. Troncos en tipi encendidos en naranja (`LOGS`, material sin luz) y DELANTE del fuego. La suya va metida entre troncos; la nuestra es abierta y se ve entera, así que **la silueta de abajo está quieta** (bailando parecía un PNG) y se mueven el interior y la punta.
- **Cuerpo** (`flame`): de la masa amarilla solo se dibuja la cara lejana, así nunca tapa los troncos; dentro del tipi, un corazón más pálido que asoma por los huecos y se cierra donde se cruzan (`heartOutline`).
- **Punta y lenguas** (`crown`, lista `TONGUES`): UN solo campo en una carta, justo detrás del eje. Sigue el contorno del cuerpo (`outline`, compartido: si se cambia, cambia en los dos) hasta cerrarse en punta, y las lenguas se le unen con un máximo suave. Sueltas, cada una en su carta, se veía el corte con el resto. Cada lengua sale en otro sitio y con otro tamaño (`dice`) y se apaga antes de quedarse en un hilo (`spent`). Arriba, rojo difuso (`FireTrail`, sin profundidad, debajo). El pie de la carta y el borde alto del cuerpo se meten uno dentro del otro, y la carta baja según el ángulo de la cámara (`drop`): si no, sale un escalón a cada lado. Comprobar la unión a ras de suelo y desde arriba.
- Resplandor rojo (`aura`), de día y de noche: una carta vertical más estrecha que el círculo de piedras, o las cortaría. Con una funda cónica se veía el cono. De noche se suma el halo ancho. Nada de esto enciende el bloom.
- El modelo trae unos troncos pequeños tumbados (`Campfire_Cylinder009`) que `PatioScene` quita. Brasas y tierra quemada en `_buildBed`. Chispas pocas, en rayita y solo de noche.
- **Llama de las antorchas** (`_flameMaterial`): una lágrima sólida, amarilla donde mira a la cámara y naranja hacia la punta. Es la original que gustó, sin ruido ni punta blanca. La misma en playa y caminos.
- **Antorchas** (`Torches.js`): grupos de 1 a 4 en `GROUPS`, 3 draws por grupo visible y los tres materiales compartidos. `uLit` es un `vec4` por grupo que se lee del objeto dibujado (`userData.lit`): un grupo no puede pasar de cuatro. Sin PointLight: la luz del suelo está pintada, sigue el terreno y se atenúa sobre la hierba, porque las matas no la reciben. Van con `lampFactor`, como las farolas. El halo es una carta vertical DETRÁS del poste (`HALO_BACK`): cruzando el cuenco lo partía en cuñas claras y oscuras.
- **Bambú solo en la playa** (`BAMBOO_GROUPS`). En el resto de la isla, la madera de vallas y farolas (`_post`): la viga de `lampPostBeam` y un cuenco cuadrado de una pieza, en inglete (`squareLathe`), con una estaca en cada esquina. Cuatro tablas sueltas dejaban las esquinas abiertas, y cambiar el fuego por farolillos no gustó.
- Sitio para una antorcha nueva: donde empieza la hierba, fuera de cualquier copa (su bajo queda por debajo de la llama), sin colliders cerca y lejos de los tiros a portería.
- **Luz de noche** (`CYCLE_STOPS`): la luna está al norte, así que las copas enseñan a la cámara la cara sin luz y viven solo de la ambiental. Más baja o más azul, los verdes y naranjas salen negros. Las estrellas van contenidas para que no se lleven la mirada.

## La casa por fuera

- **Pajaritos** (`PlazaBirds.js`): un `SkinnedMesh` para los cuatro y un draw de sombras; muelles como en `Crabs`. `BIRDS` está pensado para la primera imagen: justo fuera del susto desde el spawn (1,2, 0) y dentro del encuadre vertical; si cambia el spawn, recolocarlos. Las alturas de `PERCHES` y `BED` salen de los modelos al cargar (`_survey`): un objeto alto nuevo cerca de la plaza hay que añadirlo ahí, o volarán a través de él. Dejar libre la valla en (1,89, −2,49) ± 0,55 m: ahí duermen. El ala se modela ya plegada, apoyada en el costado (`flank`): plana, la panza la atravesaba.
- **Chimenea** (`HouseChimney.js`): con las franjas y la madera de la casa; los ladrillos rojizos desentonaban. La cámara normal, junto a la casa, corta a y ≈ 3,45: la boca queda a ~3,1 y el humo se tumba pronto con la brisa. La pendiente sale de ALTURAS por raycast, no de `hit.face.normal` (en el GLB sale mucho más plana). El humo son bolas opacas que encogen, sin transparencias, y se abren según su altura sobre la boca, no según su edad: así no la atraviesan.
- **Entrada** (`HousePlants.js`): macetas, jardinera, felpudo y regadera en 2 draws, en el marco de la puerta (`u` a la derecha, `n` hacia fuera, a 45°); si se reexporta la casa, volver a medir las paredes. La altura descuenta la cuerda de las tablas bajo la curva (`_deckAt`). Las hojas pasan por encima del borde de la maceta (`drape`), no a través: una planta nueva que desborde, igual. `sway` = metros que mueve la brisa: 0 en macetas, tierra y pie de los tallos.

## Móvil girado (pantalla ancha y baja)

- Se juega en vertical y en horizontal: todo panel o cartel nuevo se mira en 393×740, 852×393 y 667×331. Las reglas `max-width` NO cogen el móvil girado (es ancho).
- Toda la disposición horizontal está en `ui/landscape.css` (`max-height: 500px` y `min-width: 560px`; el ancho mínimo deja fuera un móvil vertical con el teclado abierto): título o pestañas a un lado, contenido al otro, botones siempre a la vista. La portada del overview, al final de `overview.css`; el mapa, en `map.css`.
- Los `.css` de cada panel se cargan en cualquier orden: lo que deba ganarles lleva un selector más específico (`body .fz-hud`, `.fz-modal .fz-games`).
- Encuadre de los minijuegos: `Camera._frameMinigames` según la FORMA de la pantalla (vertical 59°, horizontal 35° como en escritorio), recalculado en `resize()`. No fijar un fov por `isMobile`.

## Mapa

El dibujo del mapa (`static/images/map/world-map.webp`, 1024 px; el mismo archivo es la textura del panel de madera del parque) es la isla REAL vista desde arriba. Tras un cambio visible desde arriba (caminos, árboles, vallas, edificios, agua), regenerarlo con el dev server abierto (~1 min):

`node tools/render-world-map.mjs --url https://localhost:5173/`

- **Encuadre**: `MAP_FRAME` en `World/ui/mapFrame.js` (esquina noroeste y lado, en metros). Lo usan la herramienta y `WorldMap.js`: los pins y «estás aquí» caen exactos, así que se escriben con su posición real en el mundo, nunca a ojo. Si se cambia, hay que regenerar.
- La herramienta para el mundo, oculta lo que se mueve (y la hierba y las guirnaldas), quita la curvatura, acerca los tres verdes del césped entre sí y pinta una costa donde el modelo del suelo acaba en cortes rectos. Usa un teleobjetivo a 2 km, no una cámara ortográfica: el agua lee la profundidad como de perspectiva. Quita los `mrtNode` porque dibuja directo al canvas.
- Un sistema nuevo que se mueva o flote (partículas, animales, halos) hay que añadirlo a `gone` en la herramienta.
- Etiquetas: van debajo del punto salvo `pin.label` (`up`, `right`); a 242 px de ancho se pisaban. En móvil apaisado el título va al lado del mapa (`map.css`).

## Árboles y arbustos pictóricos

`World/PictorialTrees.js` + `World/scene/TreeShapes.js`, a partir de `arbol_pictorico.blend` (copa = volumen, hojas = pinceladas en su capa exterior, color = rampa según luz, profundidad y altura).

- Las posiciones salen de las referencias de Blender de los árboles antiguos (`*-tree-references.json`), más `static/models/trees/extra-tree-spots.json`: un compañero junto a ~1/3 de los árboles (arboledas con copas que se tocan), una doble fila fuera del muro norte (fondo detrás de la casa, ×1,25, sin collider, pinceladas más escasas) y racimos de 1–3 arbustos al pie de los troncos. Ese JSON se generó una vez en el navegador (solo césped, lejos de caminos, agua y cualquier collider, 5 m libres en el spawn); si cambia el mapa, hay que regenerarlo.
- La zona de color la decide el SITIO (`zoneAt`: ruido suave de ~13 m, ~40 % otoño), no el tipo antiguo. Old = 5 corazones. Lo que se planta se elige en `ZONES`, por arboledas; cada entrada tiene VARIAS rampas (verde: hoja, lima, oliva, seto, pino; otoño: naranja, rojo, ámbar, dorado) y cada árbol coge una, más un 10 % de acentos de la otra zona (`ACCENT`). Con una rampa por forma, una zona grande era un solo color. El verde azulado `menta` se quitó: parecía plástico.
- Contra la repetición: rumbo aleatorio para todos los árboles (las referencias venían en rachas de ángulos casi iguales), 6 variantes por forma, las bolas de los racimos se mueven en cada variante (`jitterClumps`) y cada planta lleva un tinte cálido/frío y claro/oscuro propio en el shader (de su `tone`). Un árbol concreto que se ve mal desde un plano importante se gira a mano en `YAW_NUDGES` (por posición del tronco).
- Formas en `SHAPES`: bolas, conos, cubos, cilindros y corazón. Las copas redondas (`bola`, `frutal`) son RACIMOS: un núcleo y tres bolas más bajas alrededor (y una arriba en `bola`); cada bola se ilumina como una masa y la copa sale más ancha y con contorno abultado. Las pinceladas enterradas bajo otra bola se vuelven a tirar fuera (`buried`). Las geométricas son superficies implícitas y cada hoja usa su gradiente como normal, así las caras se iluminan como caras. Una rampa de UN solo tono por árbol (`RAMPS`): mezclar dos paletas en una copa se probó y se descartó.
- Volumen de copa (`crownShade`, slider en `#debug`): además del sombreado por bola, toda la copa se oscurece y enfría (verde azulado, nunca negro) hacia abajo y se aclara arriba con el sol, leyendo `alto` (0 base → 1 cima de la copa, en `iRoll.w`).
- Coste: por trozo de isla de 48 m, 1 draw de troncos fusionados y 1 de volúmenes de copa solo para la sombra, más 1 de fruta. Las hojas (~120.000 en Baja, un quad instanciado por hoja, orientado a cámara en el vertex shader, sin `instanceMatrix`) van por celdas de 16 m (`LEAF_CELL`): con trozos de 48 m se procesaban casi todas en cada fotograma, se vieran o no, y eran la mitad del fotograma de un móvil. La densidad de hojas y el detalle del tronco dependen de la calidad (`treeLod`); cambiar de calidad los reconstruye.
- Hojas lejanas (`treeLod().far` = desde, hasta, parte que queda; solo móvil y Baja): cada hoja lleva un orden (`iN.w`); con la distancia las últimas encogen hasta desaparecer y las demás crecen para taparlas, sin saltos. `_updateLod` recorta `instanceCount` con la misma curva: si se toca una, tocar la otra.
- Color y luz de cada hoja se calculan por VÉRTICE (`applyCardLighting`): una carta tiene un solo color. En el fragment solo quedan la pincelada, la sombra y la ventana de ver a través. La normal de iluminación es la de la carta, que mira a la CÁMARA (three la usaba sin avisar porque el quad no tiene normales, y con ese aspecto se ajustó todo); el volumen de la copa va en la rampa. Con la normal de la copa, la cara en sombra sale mucho más oscura.
- Hojas y corteza son Lambert (la corteza con `applyDefaultLighting`), ambas fuera del GTAO (`excludeFromAO`): en la corteza el GTAO pinta de negro las grietas entre hebras. Las rampas son estrechas (~3:1 en luminancia): con las del blend, que empezaban casi en negro, la cara en sombra de cada copa salía negra. Las hojas se reparten por SUPERFICIE de cada volumen, no por volumen. Atlas: `static/texture/foliage/hojas-pinceladas-ovillos.webp` (6×5, solo cobertura): 24 pinceladas y, en la fila de arriba, 6 ovillos (`tools/leaf-curls.py` los redibuja).
- Ovillos sueltos (`addCurls` en TreeShapes): 6 pinceladas por árbol y 1 por arbusto se cambian por una espiral de un trazo, separadas entre sí, más claras en la rampa de su copa (`curlLight`, slider) y algo despegadas (`CURL_LIFT`: a 0,3 flotaban fuera de la copa contra el cielo, a 0 las tapan las vecinas). El shader las reconoce por `rnd` ≥ 1.
- Corteza: cuatro tonos planos por paleta (`BARKS`), estrechos: con un surco casi negro el tronco salía a parches duros. Marrón salvo ~1 de cada 5 árboles, según la rampa de su copa (`BARK_BY_RAMP`: abedul claro, canela, gris, ciruela en los corazones).
- Tamaño: `TREE_SIZE` (0,8) / `BUSH_SIZE` (0,7) en TreeShapes escalan todo (copa, tronco, pinceladas, fruta, límites de trozo, colliders y sombras de mancha). A 1 los árboles medían ~3 m y el bosque era un muro de hojas; a 0,7 con copas de una sola bola la isla se veía vacía al lado de los árboles antiguos; a 0,6 las copas bajaban a la cabeza del personaje. La altura encoge algo menos que el ancho (`TREE_HEIGHT_KEEP`): el bajo de la copa queda a ~0,95 m. El número de hojas va con el tamaño (pinceladas algo mayores, misma cobertura).
- Colliders: solo los troncos (cilindro). Los arbustos no tienen: el personaje los atraviesa. Arbustos de ~0,5 m como mucho (la mitad del personaje): a ×1,2 algunos le llegaban al pecho.
- Ver a través: ventana redonda en pantalla alrededor del personaje, cortada solo en las hojas cuyo CENTRO está delante de él (rampa de ~0,8 m, sin saltos), con borde de tramado 4×4 (como la cámara de Animal Crossing) y radio en metros proyectado a su distancia. Solo se abre (`seeAmount`, ~0,12 s al abrir, ~0,3 s al cerrar) mientras alguna copa (cilindro por planta en `_crowns`) cruza el segmento cámara → personaje; si no, las copas quedan intactas.
- `world.trees` sigue siendo `[{ references, colliders, shadowRadius, update }]` (árboles y arbustos; `colliders` de arbustos vacío): de ahí salen las sombras de mancha, los rayos al suelo y la cámara orbital.

## Proyectos: dos listas

`World/ui/projectsData.js`: `PROJECTS` va por ÍNDICE con los tres puestos 3D (no reordenar ni intercalar) y `AI_PROJECTS` es la otra lista («IA y Big Data»). El overview las junta en una sola lista con `group`; cambiar de pestaña oculta filas, así cada proyecto conserva su índice y las habilidades (`skillEvidence`) pueden abrirlo desde la otra pestaña (`_showProject`). Los textos en español viven en los datos y los ingleses en `locales/en.js` (por id o por posición). El vídeo de las elecciones es una animación hecha con las 20.000 simulaciones del repositorio del modelo; el sísmico, el panel real con una respuesta guardada de su API.

En el mundo los tres tablones enseñan una lista cada vez (`STAND_COLLECTIONS`: por hueco, la imagen y el proyecto; un hueco vacío es la página «Más en GitHub», pintada en un canvas):

- El interruptor (`ProjectLabels.js`, un poste con una tabla por lista, entre los dos primeros tablones) las cambia. Hasta que el jugador lo usa cambian solas cada 9 s, solo si está a entre 4,4 y 24 m. Verde = web y apps, violeta = IA: placa sobre cada tablón, tabla activa del interruptor y etiqueta del panel.
- La imagen gira en 14 lamas verticales en el shader (`_pageMaterial`), dos lecturas. Las dos texturas NUNCA pueden ser la misma al compilar: three identifica un `texture()` por su textura, funde los dos nodos y el segundo deja de poder cambiarse (la imagen nueva entraba de golpe al final). En reposo, `to` ya espera con la lista siguiente. Las páginas del tablón son 960×640, sRGB y `flipY = false`, todas iguales: el material intercambia texturas sin recompilar.
- La cámara mira al norte: una segunda fila enfrente se vería por detrás. Un cuarto proyecto de una lista va en otra lista, no en otro tablón.
- El panel del mundo cuenta cada proyecto con sus `highlights`; las `figures` son solo del overview (en el panel, en tres columnas, sobraban). Los de IA salen de los README de sus repositorios.

## Entrada al mundo (`Experience/Intro/`)

Al pulsar «Explorar», la portada se cierra sobre papel crema; el frisbee rodea el nombre dejando una liana, el perro de la portada lo atrapa y lo lanza a cámara, y el último anillo del disco es un agujero al mundo real. Tapa la carga: se construye la isla mientras vuela.

- Se dibuja en un **worker** (`intro.worker.js`, OffscreenCanvas 2D): `world.build()` y la compilación de shaders bloquean el hilo principal segundos enteros, y aquí sigue a 60 fps. El dibujo está en `introPlayer.js`, que no sabe dónde corre.
- **Menos en WebKit** (Safari y TODO navegador de iPhone; `IS_WEBKIT` en `DeviceCaps.js`): se dibuja en la página, sin worker. WebKit copia cada fotograma del worker y lo deja en cola para el hilo principal; con este bloqueado, nadie los recoge y la memoria crece (medido: 230 MB → 4,1 GB en 6 s). El iPhone cerraba la pestaña con el perro esperando. Ahí el vuelo va primero, la isla se construye con el disco ya en la boca, y todo va por trozos (`yieldIdle` en `World.build`, `_warmUpInPieces`). No volver a poner un canvas de worker en WebKit.
- Probar en WebKit sin iPhone: `apt-get install webkit2gtk-driver` y `WebKitWebDriver` + `MiniBrowser --automation --user-agent=<iPhone>` en Xvfb; mirar la memoria de `WebKitWebProcess`. Chromium con identificación de iPhone toma el camino de WebKit, pero no reproduce sus fallos.
- `Intro.js` es el lado de la página (mensajes `ready`, `drawing`, `returning`, `still`, `thrown`, `covered`, `done`, cada uno con el instante en que pasó; las esperas tienen límite de tiempo).
- `introScene.js`: `draw(t)` es función del tiempo, sin estado. El perro **espera con el disco en la boca** hasta `release(t)`, así que cubre una carga de cualquier duración (parpadea, respira y las letras dan saltitos).
- **Nada pesado mientras algo se mueve**: el worker comparte la GPU con la página, así que un tirón de GPU congela el dibujo. `intro.hold()` lo frena con suavidad hasta quedar quieto (`still`, lo antes 1,1 s después de atrapar el disco) y solo entonces se compilan los shaders; en WebKit, también se construye la isla. Lo que `world.build()` quiera dibujar en la GPU va por `experience.whenGpuIsFree()` (la paleta del césped se horneaba al despegar el disco). Al soltar, el perro parpadea y lanza. Todo movimiento de espera nuevo en `introScene.js`, multiplicado por `life(t)`. Desde el lanzamiento hasta `covered` la isla no se dibuja, para dejarle la GPU al disco.
- Tamaño: `unit` en `resize` (74 % del alto; en vertical, 95 % del ancho con una liana más redonda).
- Las letras son contornos de Fredoka (`letters.js`), no una fuente. Si cambia el nombre hay que volver a sacarlos.
- Sonido (`IntroSound.js`): solo grabaciones (pases cortos del frisbee real y el golpe de la pelota de playa para el clac), montados por `tools/synth-intro-sfx.py [A|B|C]` a partir de las grabaciones de `audio-source/sfx` (instalada la A, la que eligió el usuario; B añade kalimba, C es de juguete; el viento de ruido filtrado no convenció) (WAV en `audio-source/sfx/intro`, luego `transcode-sfx.mjs`). El clac se programa en el reloj de audio al despegar el disco, porque en ese momento `world.build()` tiene bloqueado el hilo principal; `returning` lo recoloca si el worker va tarde. Los tiempos del script son los de `introScene.js`: si cambian allí, cambiarlos y regenerar. Respeta el volumen y el silencio de los efectos.
- Sin OffscreenCanvas, con `prefers-reduced-motion` o si algo falla: pantalla con la hoja latiendo e iris negro, como antes (`_openWithIris`).

## Suelo: tierra y arena

Punto medio entre dibujo y material: **tres tonos cercanos con borde suave** (`uGroundEdge` 0,1) y una textura muy tenue encima (`uGroundDabs`, `uGroundGrain`, 0,09). Se probaron los dos extremos: manchas difusas con mucho grano parecían una foto al lado de la hierba, y tonos planos con borde duro (0,012) quedaban demasiado cartoon. Las piedrecitas pintadas gustan: conservarlas.

- `groundField` (en `TSL/FloorShader.js`) dibuja el suelo como UN campo suave (bajo = tono oscuro, medio = base, alto = claro) y se hornea en el **alfa** de la paleta del césped (`Floor._bakeGrassPalette`): sin memoria extra y sin lecturas extra, el suelo ya leía ese texel. `dirtPalette` lo corta en tonos (`uGroundStop1/2`), con el ancho del corte según `fwidth`: sin dientes de lejos, aunque el texel mida ~6 cm.
- Tierra: manchas redondeadas. Arena: ondas de dibujo (trazo oscuro con uno claro al lado, `-f·e^(-f²)`), que empiezan y acaban afiladas y siguen `z + altura` (la orilla y el pie de las dunas). Franja mojada por altura (`uWetTop`; el agua está a y ≈ −0,47). Piedrecitas planas (`uPebbleAmount`, 1 lectura, hasta 26 m); pinceladas y grano, 1 lectura cada uno, el grano solo hasta 18 m.
- Uniforms en `createDefaultFloorUniforms`, `#debug` «Suelo · tierra y arena». Los que cambian el dibujo vuelven a hornear.
- La altura sale de `positionGeometry` (sin curva). Dentro de la rama hierba/tierra no hay derivadas: `fwidth` se calcula antes.
- Borde hierba/tierra: `grassMaskAt` recorta la máscara borrosa con ruido y un umbral estrecho (0,475–0,52). La usan el color y el `lawn` del suelo; las copias de CPU usan el umbral sin ruido. Con más ruido (`uGrassEdgeRag` ≥ 0,1) salen lunares de tierra dentro de la hierba.

## Paredes y bordes de hierba

- **Paredes** (`scene/CliffWalls.js` + `TSL/CliffShader.js`, `#debug` «Paredes (estratos)»): estratos pintados en un solo draw y 7 lecturas de textura sin mipmaps. Las repisas del modelo suben y bajan medio metro, así que ninguna altura fija sirve: al cargar se hornea por vértice `aStrata` (metros sobre la repisa baja, sobre la alta y bajo el borde superior, ~45 ms). Si cambia `walls.glb`, comprobar que `bakeStrata` sigue encontrando las repisas. La normal de las repisas se aplana: si no, cogen el sol como una cinta blanca dura.
- **Bordes** (`scene/GrassBorders.js` + `scene/BorderTufts.js`, `#debug` «Bordes · matas»): las MISMAS matas del césped (máscara, tamaño y color de `Grass.js`), hundidas a la mitad para que solo asomen las puntas. Solo en la cresta y colgando del borde inferior; la cara va limpia (cubrirla de hojas se probó y era demasiado, y una mata suelta entera parece una manita). La tira mide ~0,35 m y su cara mira hacia abajo desde media altura: por eso `FACE` llega a −0,6. Repartidas una vez en CPU (`borderTuftSpacing`), un draw por trozo de 28 m, solo cerca: encogen entre 18 y 30 m (11–19 en Baja). Tira y matas comparten `softNormal`, `undersideShade` y AO: cambiar uno solo hace visible la transición.
- `falloff(desde, hasta, x)` de `NoiseNodes.js` para un smoothstep descendente: con los límites al revés el resultado no está definido en WGSL.

## Animaciones del personaje

Rig Mixamo (`human-walk-meshopt.glb`): solo los huesos `mixamorig*` tienen pesos; los `Ctrl_*` se animan pero no deforman nada.

- **Idle** = `happy` derivado al cargar (`World/CharacterClips.js`): movimiento ×0,5 alrededor de su pose media y cabeza nivelada a −2°. `happy` mira ~20° hacia arriba: desde una cámara baja parece mirar al cielo.
- **Tarareo** (`musicNotes.isSinging`): el idle cede a `happy` original + `happy` con la cabeza nivelada, mezclados por la elevación de la cámara sobre la cabeza (≥25° original, ≤5° nivelada). Son capas de la acción idle (`_idleLayers`, `_crossFade`): entran y salen con ella y sus `.weight` suman 1.
- Un clip derivado o importado debe conservar `mixamorigHips.position` **en el marco de los clips** (y ≈ 0,3 de pie): el bind pose del skin vive en otra escala (mide 2,0 de alto frente a 1,13) y `skeleton.pose()` no devuelve la pose de reposo de los clips. Una pista que falta hace que el mixer mezcle hacia el estado del nodo: salto en cada crossfade.

## Perro

- Altura: siempre la del campo (`getPitchBBox`), nunca `character.groundY` (fondo de la cápsula física, ~4 cm por encima del suelo dibujado). `DOG_FOOT_LIFT` está medido sobre las patas con piel en cada clip.
- Sentado (`DogSitPose.js`): deltas resueltos sobre los vértices de las patas, no sobre los huesos. Si se tocan, comprobar que talón y punta de los dos pies traseros quedan a ~−3 mm.
- Sombra de contacto propia (`_buildContactShadow`): la del sol está tan difuminada que la suya se pierde.

## Optimización para Rendimiento

### Rendering Pipeline

```
Frame:
  1. Update Time
  2. Update Sizes
  3. Update Camera (follow player)
  4. Update World (physics, animations, LOD)
  5. Update Renderer (render + post-processing)
```

### Técnicas de Optimización Aplicadas

1. **Instancing**
   - Grass: Millones de instancias renderizadas en 1 draw call
   - Árboles y arbustos: un quad instanciado por hoja, por trozos de isla (ver PictorialTrees)

2. **LOD (Level of Detail)**
   - Árboles: High-poly cerca, low-poly lejos
   - Terreno: Resolución adaptativa
   - Objetos dinámicos: Deshabilitados fuera de vista

3. **Shader Optimization**
   - Shaders compilados a TSL (Three.js Shading Language)
   - Compiled to native WebGPU kernels
   - Sin branching innecesario
   - Precisión: Usar `mediump` en móviles si es posible

4. **Culling Strategies**
   - **Frustum Culling**: THREE.Frustum
   - **Occlusion Culling**: Marcar objetos "occluded" como invisible
   - **Distance Culling**: Desactivar objetos lejanos

5. **Memory Management**
   - Dispose de geometrías/materiales no usados
   - Resource pooling: Reutilizar meshes
   - Lazy loading de texturas

### Physics Optimization (Rapier3D)

- Bodies inactivos en "sleep" state
- Simplified collision shapes (box, sphere, capsule)
- Broadphase: AABB tree optimization
- Narrow phase: SAT algorithm

## Estética Animal Crossing

### Paleta de Colores
- Tonos pastel: Verdes suave (0x8BC34A), Azules cielo (0x87CEEB)
- Sin colores saturados
- Iluminación suave sin sombras duras

### Geometría
- Formas redondeadas (chamfered edges)
- Low-poly estilizado
- Proporciones cartoonish (cabeza grande, cuerpo compacto)

### Movimiento
- Animaciones fluidas y suaves
- Bounce físico realista
- Transiciones sin cutouts abruptos
- Delay en key poses (anticipation, recovery)

### UI
- Menús con estilo documento/carta
- Tonos acordes a la paleta
- Iconografía simple y clara

## Comunicación Entre Componentes

### Event Emitter Pattern
```javascript
class EventEmitter {
  on(event, callback) { /* ... */ }
  off(event, callback) { /* ... */ }
  emit(event, ...args) { /* ... */ }
}

this.time.on('tick', () => this.update());
this.sizes.on('resize', () => this.resize());
```

### Direct Reference Pattern
```javascript
// No hay window.experience: el singleton se obtiene construyéndolo.
import Experience from '../Experience.js'
const experience = new Experience()   // devuelve la instancia existente
experience.world.scene.add(mesh)
experience.renderer.setIrisTransitionSize(0.5)
```

## Estructura de Carpetas

El proyecto vive en `my-portfolio/` (Vite con `root: 'src/'`, assets en `static/`, herramientas de assets en `tools/`).

```
my-portfolio/src/
├── script.js                    # Entry point
└── Experience/
    ├── Experience.js            # Singleton orchestrator
    ├── Camera.js, Renderer.js, CoverScene.js, Preloader.js, sources.js
    ├── Intro/                   # Entrada al mundo: worker, dibujo y letras
    ├── Utils/                   # Time, Sizes, Quality, DynamicResolution, Resources,
    │                            # Debug (#debug), StatsOverlay (#stats), AudioManager,
    │                            # MobileControls, GamepadControls, i18n…
    └── World/                   # World.js + ~50 sistemas (Character, Grass, PictorialTrees,
        │                        # Trees, Environment, Fire, minijuegos, HouseInterior…)
        ├── TSL/                 # FloorShader, GroundShader, StylizedWaterShader,
        │                        # CloudShader, NoiseNodes
        ├── scene/               # Floor, CliffWalls, BorderTufts, StaticPiece, StylizedPropMaterial,
        │                        # SceneUtils (incl. mergeStaticMeshes)…
        └── ui/                  # Overview, modales, HeroViewport…
```

## Performance Targets

- **Desktop**: 60 FPS, 1080p
- **Tablet**: 30+ FPS, 720p
- **Mobile**: 30 FPS, 360p adaptive
- **Bundle**: < 1.5 MB gzipped
- **Initial Load**: < 2 seconds

---

# Three.js & WebGPU/TSL Guide

## Import Maps & Setup

Always use modern import maps pattern, NOT outdated CDN patterns:

```javascript
// ✅ CORRECT
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// ❌ WRONG
<script src="https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js"></script>
```

## Renderer Selection

- **WebGLRenderer**: Maximum compatibility (default, mature backend)
- **WebGPURenderer**: Use for custom shaders, TSL, compute shaders, advanced materials

This project uses **WebGPURenderer**.

## TSL (Three.js Shading Language)

When using WebGPURenderer, use TSL instead of raw GLSL:

```javascript
// ✅ Use TSL nodes
import { texture, uv, color, time } from 'three/tsl';
const material = new THREE.MeshStandardNodeMaterial();
material.colorNode = texture(myTexture).mul(color(0xff0000));

// ❌ Don't use raw GLSL strings
material.onBeforeCompile = (shader) => { /* string manipulation */ }
```

## Node Material Classes (for WebGPU/TSL)

- `MeshBasicNodeMaterial`
- `MeshStandardNodeMaterial`
- `MeshPhysicalNodeMaterial`
- `LineBasicNodeMaterial`
- `SpriteNodeMaterial`

## Shader Files Reference

- Floor shader: `my-portfolio/src/Experience/World/TSL/FloorShader.js`
- Water shader: `my-portfolio/src/Experience/World/TSL/StylizedWaterShader.js`
- Ground shader: `my-portfolio/src/Experience/World/TSL/GroundShader.js`
- Cloud shader: `my-portfolio/src/Experience/World/TSL/CloudShader.js`
- Noise utilities: `my-portfolio/src/Experience/World/TSL/NoiseNodes.js`
- Props estilizados: `my-portfolio/src/Experience/World/scene/StylizedPropMaterial.js`

Always check `llms-full.txt` for complete Three.js examples and API documentation.

---

# Performance Optimization Checklist

When adding new features or modifying existing code, verify:

### Rendering
- [ ] Using instancing for repeated objects (not individual meshes)
- [ ] LOD system enabled for complex geometry
- [ ] Shaders compiled to TSL, not raw GLSL
- [ ] Unnecessary draw calls eliminated
- [ ] Textures atlased or compressed with Draco
- [ ] Fog/bloom effects limited to visible area

### Physics
- [ ] Collision shapes simplified (box/sphere, not mesh)
- [ ] Sleeping bodies properly configured
- [ ] Raycast queries cached/throttled
- [ ] Physics update rate synchronized with render

### Memory
- [ ] Disposed geometries/materials on cleanup
- [ ] No memory leaks from event listeners
- [ ] Texture atlasing to reduce VRAM usage
- [ ] Resource pooling for frequently created objects

### Mobile Specific
- [ ] Quality settings adapted for low-end devices
- [ ] Touch events debounced/throttled
- [ ] Canvas resolution adaptive
- [ ] No memory spike from resource loading

## Common Patterns

### Instancing (Grass, Trees)
```javascript
// ✅ CORRECT
const instancedMesh = new THREE.InstancedMesh(geometry, material, count);

// ❌ WRONG
for (let i = 0; i < count; i++) {
  scene.add(new THREE.Mesh(geometry, material));
}
```

### Terrain LOD
```javascript
const distance = camera.position.distanceTo(terrainPosition);
if (distance < 50) terrain.setDetail('high');
else if (distance < 200) terrain.setDetail('medium');
else terrain.setDetail('low');
```

### Shader Optimization
```javascript
// ✅ EFFICIENT
const colorNode = texture(baseMap).mul(color(diffuse));

// ❌ INEFFICIENT - Multiple samples
const final = texture(map1).mul(texture(map2)).add(texture(map3));
```

### Physics Bodies
```javascript
// ✅ CORRECT - Sleeping, simple shapes
const body = world.createRigidBody(RigidBodyDesc.fixed());
const shape = ColliderDesc.box(1, 1, 1);
body.sleep();

// ❌ WRONG - Complex mesh collider, always active
const collider = ColliderDesc.trimesh(vertices, indices);
```

## Adaptive Quality System

- **Nivel** (Alta/Baja) en `Quality.js`: lo elige el user agent o el usuario, nunca los FPS.
- **Resolución dinámica** en `Utils/DynamicResolution.js`: escalones 1 → 0,8 → 0,65 → 0,55 del pixelRatio del dispositivo (nunca por debajo de 1). Decide con la mediana del frame: baja por debajo de 45 fps y sube por encima de ~57 con retroceso exponencial para no oscilar. Si al llegar al último escalón el frame no ha mejorado un 15 %, el cuello de botella no era la resolución (CPU, o pantalla limitada a 30 Hz): vuelve a resolución completa. Historial: `experience.renderer._dynRes.history`.

## Trampas de three r183–r187 aprendidas (medidas, no supuestas)

- `RenderPipeline` solo recompila si `needsUpdate = true`; asignar `outputNode` no basta (`_buildPostProcessingPipeline` ya lo marca).
- `RTTNode`/`convertToTexture` se re-renderizan en **cada** `renderer.render()` que los usa, y `FRAME` no lo evita (el contador de frame avanza en cada render anidado). Para una vez por frame: `autoUpdate = false` + `textureNeedsUpdate = true` a mano.
- `DenoiseNode` es un nodo en línea, no un pase: se recalcula en cada shader que lo samplee.
- En `positionNode` de un InstancedMesh, desde **r187** `positionLocal` llega YA instanciado (en r183 llegaba sin la instancia). Grass y Flowers trabajan en espacio mundo respecto a la raíz de cada instancia (`aInstanceWorldPos`); las hojas de PictorialTrees no usan `instanceMatrix` (su centro va en `iCenter`); la altura local sale de `positionGeometry`. Valida cualquier cambio así moviendo la cámara, no con capturas fijas.
- Los transparentes `DoubleSide` se dibujan dos veces salvo `forceSinglePass = true`.
- `NodeMaterialObserver` solo refresca los uniforms del grupo por objeto si el material tiene algún nodo, el objeto cambia o hay animación. Un uniform global que todos los shaders leen (como la curva) debe ir en `renderGroup`/`frameGroup`.
- `pow` con base negativa es NaN en Direct3D (en el WebGL por software de los tests no: no se reproduce ahí). `1 − max(N·V, 0)` puede ser negativo por redondeo donde la superficie mira de frente a la cámara: usar `.oneMinus().clamp(0, 1)`. Un NaN no se anula multiplicando por 0, y un solo píxel basta para que el bloom (desenfoca hasta 1/32) deje media pantalla en negro un fotograma, con borde recto y solo si hay una fuente de bloom en pantalla. El pipeline filtra el color de la escena (`sceneColor`) antes de usarlo; no leer `sceneTexel` directamente.
- El pase de sombra hereda `map.a`, `colorNode.a`, `castShadowNode` y `maskShadowNode`, **no** `opacityNode`.
- Safari 26 (WebGPU) sube en negro un PNG con paleta o con menos de 8 bits por canal, sin avisar: el atlas de hojas era uno de 4 bits y en el iPhone no salía ninguna hoja. Toda textura que vaya a la gráfica, en RGB o RGBA de 8 bits (WebP, o PNG sin cuantizar); ojo con `quantize`, pngquant y similares. Los `*-cpu.png` pueden llevarla: solo los lee el canvas.
- En Firefox three no desactiva la uniformidad de derivadas de WGSL: dentro de ramas por píxel hay que samplear con `.level(0)`.
- Vite: tras editar módulos, reiniciar el dev server antes de medir; los `?t=` del HMR pueden duplicar el singleton de `Experience`.

## Performance Targets by Device

- **High-end Desktop** (RTX 3080): 144 FPS
- **Mid-range Desktop** (RTX 2070): 60 FPS
- **Low-end Laptop** (Intel UHD): 30 FPS
- **Tablet** (iPad Pro): 60 FPS
- **Mobile** (iPhone 15): 30 FPS
- **Old Mobile** (iPhone 12): 20 FPS

## Mobile-Specific Optimizations

```javascript
// Touch throttling
let lastTouchTime = 0;
canvas.addEventListener('touchmove', (e) => {
  const now = Date.now();
  if (now - lastTouchTime < 16) return;
  lastTouchTime = now;
});

// Pause when hidden
document.addEventListener('visibilitychange', () => {
  if (document.hidden) renderer.setAnimationLoop(null);
  else renderer.setAnimationLoop(animate);
});
```

## Debugging

- `#debug`: panel lil-gui (se descarga solo con este hash).
- `#stats`: overlay con draws, triángulos, ms y resolución del frame completo (todos los pases). Úsalo antes y después de cada cambio de rendimiento, en el dispositivo que importa.
