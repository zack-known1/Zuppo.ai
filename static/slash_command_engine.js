/**
 * PART 1: SMART SLASH-COMMAND DATABASE, HYBRID ADVISOR ENGINE, LINTER & COMPILER
 * Modular UMD engine (zero external dependencies) with:
 * - All 8 Video Production Slash-Command Categories
 * - 56+ High-Impact Starter Commands + JSON/CSV Bulk Importer + localStorage Persistence
 * - Mode A: Offline Rule & Keyword Scoring Recommendation Engine
 * - Mode B: Pluggable Async LLM API Hook (`getAIRecommendations`)
 * - 8-Point "What's Missing in Your Video" Audit Checklist
 * - Real-time Conflict & Overload (>5 tags) Guard
 * - Smart Final Prompt + Technical Filter Metadata (CSS / WebGL / FFmpeg) Compiler
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.SlashCommandEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const CATEGORIES = Object.freeze([
    'Color Grading & Palette',
    'Contrast, Exposure & Dynamic Range',
    'Film Stocks, Emulations & Textures',
    'Lighting, Atmosphere & Weather',
    'Camera Angles & Shot Framing',
    'Camera Movement & Lens Effects',
    'Realism, Style & Horror/Cinematic Staging',
    'Video Editing, Pacing & Post-Production'
  ]);

  const STORAGE_KEYS = Object.freeze({
    CUSTOM_COMMANDS: 'zuppo_slash_custom_cmds_v1',
    FAVORITES: 'zuppo_slash_favorites_v1',
    RECENT: 'zuppo_slash_recent_cmds_v1',
    IMPORTED_PACKS: 'zuppo_slash_imported_packs_v1'
  });

  // =========================================================================
  // 1. STARTER SEED DATABASE (56 HIGH-IMPACT COMMANDS ACROSS ALL 8 CATEGORIES)
  // =========================================================================
  const STARTER_COMMANDS = [
    // 1) Color Grading & Palette
    {
      cmd: '/TealOrange',
      category: 'Color Grading & Palette',
      shortDesc: 'Cool teal-cyan shadows paired with warm amber skin tones',
      promptExpansion: 'cinematic teal and orange color grade pushing shadows toward cool teal-cyan while keeping natural warm amber skin tones and highlights',
      visualParams: { cssFilter: 'contrast(1.08) saturate(1.12)', webglPreset: 'teal_orange_lut', ffmpegNote: 'colorbalance=bs=0.06:gs=-0.02:rs=-0.04:rh=0.05' },
      tags: ['cinema', 'action', 'blockbuster', 'portrait', 'drama'],
      conflictsWith: ['/Monochrome', '/BlackAndWhite', '/NoirBW', '/PastelSoft', '/Sepia'],
      pairsWellWith: ['/35mmFilm', '/AnamorphicWidescreen', '/SlowDollyIn'],
      priority: 'core'
    },
    {
      cmd: '/Moody',
      category: 'Color Grading & Palette',
      shortDesc: 'Lowers midtone brightness and desaturates primaries for brooding drama',
      promptExpansion: 'moody brooding atmospheric color palette with controlled low midtones and desaturated muted primaries',
      visualParams: { cssFilter: 'brightness(0.92) contrast(1.10) saturate(0.84)', webglPreset: 'moody_grade', ffmpegNote: 'eq=brightness=-0.05:contrast=1.10:saturation=0.84' },
      tags: ['horror', 'thriller', 'mystery', 'shadow', 'night', 'drama', 'rain'],
      conflictsWith: ['/VibrantPop', '/HyperVivid', '/BarbiePop', '/HighKeyPortrait'],
      pairsWellWith: ['/RainyNight', '/LowKeyPortrait', '/DarkVignette'],
      priority: 'core'
    },
    {
      cmd: '/MidnightIndigo',
      category: 'Color Grading & Palette',
      shortDesc: 'Deep velvety indigo-blue night tones preserving shadow fold details',
      promptExpansion: 'deep velvety midnight-indigo night palette preserving clean shadow separation across folds and walls',
      visualParams: { cssFilter: 'brightness(0.93) contrast(1.06) saturate(0.92) hue-rotate(-4deg)', webglPreset: 'midnight_indigo', ffmpegNote: 'colorbalance=bs=0.10:rs=-0.04' },
      tags: ['horror', 'night', 'blue', 'mystery', 'outdoor', '3d'],
      conflictsWith: ['/GoldenHour', '/BrightDaylight', '/DesertSand'],
      pairsWellWith: ['/LanternLight', '/MoonlightCool', '/PleatedDrapery'],
      priority: 'core'
    },
    {
      cmd: '/RedBlack',
      category: 'Color Grading & Palette',
      shortDesc: 'Deep crimson highlights emerging from rich obsidian shadows',
      promptExpansion: 'rich obsidian dark shadows punctuated by deep crimson-red atmospheric accents for intense suspense',
      visualParams: { cssFilter: 'contrast(1.16) brightness(0.88) saturate(1.05)', webglPreset: 'red_black_thriller', ffmpegNote: 'colorbalance=rs=0.12:bs=-0.05:gs=-0.05' },
      tags: ['horror', 'blood', 'danger', 'villain', 'thriller', 'dark'],
      conflictsWith: ['/PastelSoft', '/HighKeyPortrait', '/BrightDaylight'],
      pairsWellWith: ['/UnderLighting', '/Chiaroscuro', '/DarkVignette'],
      priority: 'core'
    },
    {
      cmd: '/BleachBypass',
      category: 'Color Grading & Palette',
      shortDesc: 'High-contrast silver-retained gritty desaturated metallic look',
      promptExpansion: 'silver-retained bleach bypass film look with crisp metallic highlights and gritty low-saturation contrast',
      visualParams: { cssFilter: 'contrast(1.22) saturate(0.62)', webglPreset: 'bleach_bypass', ffmpegNote: 'eq=contrast=1.22:saturation=0.62' },
      tags: ['gritty', 'action', 'crime', 'horror', 'thriller', 'documentary'],
      conflictsWith: ['/VibrantPop', '/PastelSoft', '/KodakGold200'],
      pairsWellWith: ['/FilmGrainHeavy', '/HandheldShaky', '/DutchAngle'],
      priority: 'enhancement'
    },
    {
      cmd: '/VibrantPop',
      category: 'Color Grading & Palette',
      shortDesc: 'Boosted color separation & saturation for energetic commercials/comedy',
      promptExpansion: 'vibrant energetic color palette with crisp chroma separation and punchy lively commercial saturation',
      visualParams: { cssFilter: 'contrast(1.08) saturate(1.24) brightness(1.04)', webglPreset: 'vibrant_pop', ffmpegNote: 'eq=saturation=1.24:contrast=1.08' },
      tags: ['comedy', 'funny', 'ad', 'commercial', 'product', 'battery', 'reels', 'kids'],
      conflictsWith: ['/Moody', '/Desaturated', '/BleachBypass', '/NoirBW', '/Monochrome'],
      pairsWellWith: ['/HighKeyPortrait', '/JumpCut', '/PunchyContrast'],
      priority: 'core'
    },
    {
      cmd: '/Cyberpunk',
      category: 'Color Grading & Palette',
      shortDesc: 'High-contrast night palette driven by magenta, cyan & acid neon',
      promptExpansion: 'high-contrast neon night aesthetic with vibrant electric cyan, magenta, and acid highlights reflecting off wet textures',
      visualParams: { cssFilter: 'contrast(1.16) saturate(1.28) brightness(0.96)', webglPreset: 'cyberpunk_neon', ffmpegNote: 'eq=contrast=1.16:saturation=1.28' },
      tags: ['neon', 'product', 'scifi', 'night', 'cyber', 'futuristic'],
      conflictsWith: ['/PastelSoft', '/VintageFilm', '/GoldenHour', '/NaturalOvercast'],
      pairsWellWith: ['/NeonSignGlow', '/AnamorphicWidescreen', '/WetStreets'],
      priority: 'core'
    },
    {
      cmd: '/PastelSoft',
      category: 'Color Grading & Palette',
      shortDesc: 'Low-contrast airy pastel tones with gentle creamy highlights',
      promptExpansion: 'soft low-contrast pastel color harmony with creamy highlights and gentle soothing shadows',
      visualParams: { cssFilter: 'contrast(0.92) saturate(0.88) brightness(1.06)', webglPreset: 'pastel_soft', ffmpegNote: 'eq=contrast=0.92:brightness=0.04:saturation=0.88' },
      tags: ['calm', 'lifestyle', 'tutorial', 'soft', 'emotional', 'morning'],
      conflictsWith: ['/RedBlack', '/Moody', '/NoirBW', '/Cyberpunk', '/GrittyDark'],
      pairsWellWith: ['/OvercastSoft', '/KodakPortra400', '/SoftContrast'],
      priority: 'core'
    },

    // 2) Contrast, Exposure & Dynamic Range
    {
      cmd: '/HighKeyPortrait',
      category: 'Contrast, Exposure & Dynamic Range',
      shortDesc: 'Bright airy shadowless exposure ideal for comedy, ads & clean explainers',
      promptExpansion: 'bright airy high-key studio exposure with soft wraparound illumination and minimal shadows',
      visualParams: { cssFilter: 'brightness(1.10) contrast(1.02)', webglPreset: 'high_key', ffmpegNote: 'eq=brightness=0.08' },
      tags: ['comedy', 'ad', 'tutorial', 'clean', 'product', 'bright', 'funny'],
      conflictsWith: ['/LowKeyPortrait', '/RainyNight', '/Moody', '/CrushedBlacks', '/Underexposed'],
      pairsWellWith: ['/VibrantPop', '/RingLight', '/CrispWhites'],
      priority: 'core'
    },
    {
      cmd: '/LowKeyPortrait',
      category: 'Contrast, Exposure & Dynamic Range',
      shortDesc: 'Dark shadow-heavy exposure sculpted by selective pools of key light',
      promptExpansion: 'low-key dramatic exposure with deep enclosing shadows and narrow selective pools of sculpting light',
      visualParams: { cssFilter: 'brightness(0.86) contrast(1.16)', webglPreset: 'low_key', ffmpegNote: 'eq=brightness=-0.08:contrast=1.16' },
      tags: ['horror', 'mystery', 'thriller', 'night', 'shadow', 'drama'],
      conflictsWith: ['/HighKeyPortrait', '/BrightDaylight', '/ClinicalBright'],
      pairsWellWith: ['/Moody', '/LanternLight', '/DarkVignette'],
      priority: 'core'
    },
    {
      cmd: '/Chiaroscuro',
      category: 'Contrast, Exposure & Dynamic Range',
      shortDesc: 'Dramatic sculptural interplay between intense light beams & deep dark',
      promptExpansion: 'sculptural chiaroscuro contrast balancing warm directional light beams against deep dimensional shadows',
      visualParams: { cssFilter: 'contrast(1.20) brightness(0.92)', webglPreset: 'chiaroscuro', ffmpegNote: 'eq=contrast=1.20' },
      tags: ['horror', 'villain', 'mystery', 'sculpture', '3d', 'drama'],
      conflictsWith: ['/ClinicalBright', '/PastelSoft', '/HighKeyPortrait'],
      pairsWellWith: ['/RedBlack', '/RimLighting', '/MediumCloseUp'],
      priority: 'enhancement'
    },
    {
      cmd: '/MatteFinish',
      category: 'Contrast, Exposure & Dynamic Range',
      shortDesc: 'Soft lifted blacks preventing crushed pitch-black darkness',
      promptExpansion: 'velvety matte finish lifting deep black points slightly so dark robes, bricks, and shadows retain readable detail without crushed pitch-black clipping',
      visualParams: { cssFilter: 'contrast(0.96) brightness(1.03)', webglPreset: 'matte_lifted_blacks', ffmpegNote: 'curves=all=0/0.04 0.5/0.52 1/0.96' },
      tags: ['3d', 'cgi', 'clay', 'horror', 'film', 'balanced', 'blender'],
      conflictsWith: ['/CrushedBlacks', '/InkBlack', '/StarkContrast'],
      pairsWellWith: ['/3DCGIMatte', '/MidnightIndigo', '/AmbientOcclusion'],
      priority: 'enhancement'
    },
    {
      cmd: '/DarkVignette',
      category: 'Contrast, Exposure & Dynamic Range',
      shortDesc: 'Gradual shadowed edges framing center subjects in claustrophobic focus',
      promptExpansion: 'subtle progressive dark edge vignette subtly focusing viewer attention onto the illuminated center subjects',
      visualParams: { cssFilter: 'contrast(1.06)', webglPreset: 'dark_vignette', ffmpegNote: 'vignette=angle=PI/4' },
      tags: ['horror', 'mystery', 'thriller', 'night', 'focus', 'haveli'],
      conflictsWith: ['/HighKeyPortrait', '/BrightDaylight'],
      pairsWellWith: ['/SlowDollyIn', '/LowKeyPortrait', '/SymmetricalFrame'],
      priority: 'polish'
    },
    {
      cmd: '/AmbientOcclusion',
      category: 'Contrast, Exposure & Dynamic Range',
      shortDesc: 'Soft contact shadows grounding feet, folds, and architectural crevices',
      promptExpansion: 'soft 3D contact ambient occlusion darkening tight robe pleats, doorway seams, and floor contact points for grounded realism',
      visualParams: { cssFilter: 'contrast(1.05)', webglPreset: 'ao_soft', ffmpegNote: 'unsharp=3:3:0.4' },
      tags: ['3d', 'cgi', 'blender', 'realism', 'clay', 'architecture'],
      conflictsWith: ['/FlatVector', '/Overexposed'],
      pairsWellWith: ['/3DCGIMatte', '/PleatedDrapery', '/GroundedContact'],
      priority: 'enhancement'
    },
    {
      cmd: '/PunchyContrast',
      category: 'Contrast, Exposure & Dynamic Range',
      shortDesc: 'Modern commercial crisp contrast tuned for mobile & Reels screens',
      promptExpansion: 'clean punchy modern commercial contrast optimizing clarity and subject pop on mobile displays',
      visualParams: { cssFilter: 'contrast(1.14) saturate(1.06)', webglPreset: 'punchy_social', ffmpegNote: 'eq=contrast=1.14' },
      tags: ['reels', 'shorts', 'ad', 'tutorial', 'product', 'modern'],
      conflictsWith: ['/LogFlat', '/LowContrast', '/DreamyHaze'],
      pairsWellWith: ['/VibrantPop', '/Vertical9x16', '/HookFirst3Sec'],
      priority: 'enhancement'
    },

    // 3) Film Stocks, Emulations & Textures
    {
      cmd: '/3DCGIMatte',
      category: 'Film Stocks, Emulations & Textures',
      shortDesc: 'Semi-realistic Blender/indie-3D-CGI aesthetic with matte clay-fabric shaders',
      promptExpansion: 'semi-realistic Blender indie-3D-CGI render aesthetic with matte clay-fabric PBR shaders, subtle surface micro-bump, and sculpted lighting depth (zero 2D cartoon outlines)',
      visualParams: { cssFilter: 'contrast(1.05) saturate(0.98)', webglPreset: 'pbr_clay_matte', ffmpegNote: 'format=yuv420p' },
      tags: ['3d', 'cgi', 'blender', 'clay', 'horror', 'animation', 'stylized'],
      conflictsWith: ['/2DCartoon', '/PixelArt16Bit', '/OilPainting'],
      pairsWellWith: ['/MatteFinish', '/AmbientOcclusion', '/NoCartoonOutlines'],
      priority: 'core'
    },
    {
      cmd: '/Cinestill800T',
      category: 'Film Stocks, Emulations & Textures',
      shortDesc: 'Tungsten cinema night stock with cool night blues & warm lamp halation',
      promptExpansion: 'Cinestill 800T tungsten motion-picture film emulation with cool blue-grey night atmosphere and warm red-amber halation around glowing lanterns',
      visualParams: { cssFilter: 'contrast(1.08) saturate(1.04) hue-rotate(-3deg)', webglPreset: 'cinestill_800t', ffmpegNote: 'colorbalance=bs=0.07:rh=0.06' },
      tags: ['night', 'rain', 'lantern', 'neon', 'cinema', 'horror', 'thriller'],
      conflictsWith: ['/BrightDaylight', '/HighNoonSun', '/PixelArt16Bit'],
      pairsWellWith: ['/RainyNight', '/LanternLight', '/FilmGrainFine'],
      priority: 'core'
    },
    {
      cmd: '/VintageFilm',
      category: 'Film Stocks, Emulations & Textures',
      shortDesc: '1990s analog 35mm film grain with warm skin and soft lifted blacks',
      promptExpansion: 'nostalgic 1990s analog 35mm film stock look with organic luminance grain, warm nostalgic highlights, and subtle lifted blacks',
      visualParams: { cssFilter: 'sepia(0.14) contrast(1.04) saturate(0.94)', webglPreset: 'vintage_90s', ffmpegNote: 'noise=alls=10:allf=t' },
      tags: ['vintage', '1990s', 'retro', 'nostalgia', 'memory', 'story'],
      conflictsWith: ['/CrispWhites', '/ClinicalBright', '/NeonBlue', '/Cyberpunk'],
      pairsWellWith: ['/FilmGrainFine', '/GoldenHour', '/KodakGold200'],
      priority: 'core'
    },
    {
      cmd: '/KodakPortra400',
      category: 'Film Stocks, Emulations & Textures',
      shortDesc: 'Creamy, flattering natural skin tones and soft filmic color harmony',
      promptExpansion: 'Kodak Portra 400 film emulation with creamy natural subsurface skin tones and gentle balanced filmic highlights',
      visualParams: { cssFilter: 'saturate(1.04) contrast(1.02) brightness(1.02)', webglPreset: 'portra_400', ffmpegNote: 'eq=saturation=1.04:brightness=0.02' },
      tags: ['portrait', 'human', 'skin', 'lifestyle', 'story', 'tutorial'],
      conflictsWith: ['/NoirBW', '/BleachBypass', '/Cyberpunk'],
      pairsWellWith: ['/SubsurfaceScatter', '/MediumCloseUp', '/SoftContrast'],
      priority: 'enhancement'
    },
    {
      cmd: '/FoundFootage',
      category: 'Film Stocks, Emulations & Textures',
      shortDesc: 'Raw handheld camcorder horror realism with grit & authentic sensor noise',
      promptExpansion: 'raw unpolished found-footage horror realism with handheld immediacy and gritty low-light texture',
      visualParams: { cssFilter: 'contrast(1.16) saturate(0.76)', webglPreset: 'found_footage', ffmpegNote: 'noise=alls=16:allf=t' },
      tags: ['horror', 'scary', 'ghost', 'bhoot', 'night', 'raw'],
      conflictsWith: ['/3DCGIMatte', '/OctaneRender', '/PastelSoft'],
      pairsWellWith: ['/HandheldShaky', '/UnderLighting', '/FilmGrainHeavy'],
      priority: 'core'
    },
    {
      cmd: '/VHSTape',
      category: 'Film Stocks, Emulations & Textures',
      shortDesc: '1980s–90s magnetic tape chroma bleed, scanlines & retro tracking artifacts',
      promptExpansion: 'authentic 1990s VHS tape emulation with subtle horizontal scanlines, warm chroma bleed, and analog softness',
      visualParams: { cssFilter: 'contrast(1.06) saturate(0.92) blur(0.35px)', webglPreset: 'vhs_90s', ffmpegNote: 'noise=alls=14:allf=t' },
      tags: ['vintage', '1990s', '1980s', 'retro', 'vhs', 'horror'],
      conflictsWith: ['/Upscale4K', '/ZeissMasterPrime', '/3DCGIMatte'],
      pairsWellWith: ['/VintageFilm', '/Academy4x3', '/HandheldMicro'],
      priority: 'enhancement'
    },
    {
      cmd: '/FilmGrainFine',
      category: 'Film Stocks, Emulations & Textures',
      shortDesc: 'Subtle organic 35mm cinema grain eliminating sterile digital flatness',
      promptExpansion: 'subtle organic 35mm film grain adding physical tactile depth across walls, mist, and skin without muddying detail',
      visualParams: { cssFilter: 'contrast(1.02)', webglPreset: 'film_grain_fine', ffmpegNote: 'noise=alls=6:allf=t+u' },
      tags: ['cinema', 'film', '3d', 'cgi', 'realism', 'horror', 'drama'],
      conflictsWith: ['/DenoiseClean'],
      pairsWellWith: ['/3DCGIMatte', '/Cinestill800T', '/MatteFinish'],
      priority: 'polish'
    },

    // 4) Lighting, Atmosphere & Weather
    {
      cmd: '/RainyNight',
      category: 'Lighting, Atmosphere & Weather',
      shortDesc: 'Wet glistening surfaces, multi-layer diagonal rain & dark moody air',
      promptExpansion: 'heavy diagonal night rain streaks across multiple depth planes, damp stone textures, and cool overcast moody sky',
      visualParams: { cssFilter: 'contrast(1.10) brightness(0.91) saturate(0.90)', webglPreset: 'rain_night_v1', ffmpegNote: 'eq=brightness=-0.05:contrast=1.10' },
      tags: ['horror', 'thriller', 'night', 'rain', 'barish', 'outdoor', 'moody', 'haveli'],
      conflictsWith: ['/GoldenHour', '/HighKeyPortrait', '/BrightDaylight', '/HighNoonSun'],
      pairsWellWith: ['/Cinestill800T', '/LanternLight', '/VolumetricFog'],
      priority: 'core'
    },
    {
      cmd: '/GoldenHour',
      category: 'Lighting, Atmosphere & Weather',
      shortDesc: 'Warm amber low-angle sunset/sunrise light with long soft shadows',
      promptExpansion: 'warm golden-hour sunlight casting soft amber rim glow and long gentle directional shadows',
      visualParams: { cssFilter: 'sepia(0.18) saturate(1.18) brightness(1.05)', webglPreset: 'golden_hour', ffmpegNote: 'colorbalance=rs=0.10:gs=0.04:bs=-0.08' },
      tags: ['outdoor', 'sunset', 'warm', 'village', 'emotional', 'happy', 'nature'],
      conflictsWith: ['/RainyNight', '/MidnightIndigo', '/MoonlightCool', '/SnowfallGentle'],
      pairsWellWith: ['/WarmTone', '/BacklitGlow', '/KodakGold200'],
      priority: 'core'
    },
    {
      cmd: '/BrightDaylight',
      category: 'Lighting, Atmosphere & Weather',
      shortDesc: 'Crisp sunlit daytime illumination with open shadows & vivid colors',
      promptExpansion: 'bright crisp daytime natural sunlight with open balanced shadows and clean cheerful colors',
      visualParams: { cssFilter: 'brightness(1.08) saturate(1.10)', webglPreset: 'bright_day', ffmpegNote: 'eq=brightness=0.06:saturation=1.10' },
      tags: ['day', 'sunny', 'comedy', 'kids', 'outdoor', 'ad'],
      conflictsWith: ['/RainyNight', '/LowKeyPortrait', '/MidnightIndigo', '/UnderLighting'],
      pairsWellWith: ['/VibrantPop', '/HighKeyPortrait', '/WideShot'],
      priority: 'core'
    },
    {
      cmd: '/LanternLight',
      category: 'Lighting, Atmosphere & Weather',
      shortDesc: 'Localized warm pale-yellow doorframe lantern pools surrounded by cool night',
      promptExpansion: 'two warm pale-yellow doorframe oil lanterns casting soft flickering #F8E9A1 rim glow against cool blue-grey overcast night shadows',
      visualParams: { cssFilter: 'contrast(1.06)', webglPreset: 'lantern_warm_cool', ffmpegNote: 'eq=gamma=1.04' },
      tags: ['horror', 'haveli', 'night', 'lantern', 'village', 'mystery', '3d'],
      conflictsWith: ['/HighNoonSun', '/ClinicalBright'],
      pairsWellWith: ['/MidnightIndigo', '/RainyNight', '/VolumetricFog'],
      priority: 'core'
    },
    {
      cmd: '/VolumetricFog',
      category: 'Lighting, Atmosphere & Weather',
      shortDesc: 'Drifting cool misty haze through doorways & depth planes',
      promptExpansion: 'soft slow-drifting volumetric cool grey-blue mist inside open doorways and layered between background trees',
      visualParams: { cssFilter: 'contrast(0.98) brightness(1.02)', webglPreset: 'volumetric_fog', ffmpegNote: 'eq=contrast=0.98' },
      tags: ['horror', 'mystery', 'fog', 'mist', 'haveli', 'forest', 'shadow'],
      conflictsWith: ['/HighNoonSun', '/CrispWhites'],
      pairsWellWith: ['/MistyInterior', '/DoorwayThreshold', '/RainyNight'],
      priority: 'enhancement'
    },
    {
      cmd: '/SnowfallGentle',
      category: 'Lighting, Atmosphere & Weather',
      shortDesc: 'Slow drifting snowflakes catching cool moonlight & warm lamps',
      promptExpansion: 'soft drifting winter snowfall against deep cold indigo night sky and frosty ground',
      visualParams: { cssFilter: 'saturate(0.86) contrast(1.06) brightness(0.98)', webglPreset: 'snowfall_night', ffmpegNote: 'colorbalance=bs=0.08' },
      tags: ['snow', 'winter', 'barf', 'cold', 'night', 'forest'],
      conflictsWith: ['/GoldenHour', '/DesertSand', '/HighNoonSun'],
      pairsWellWith: ['/MoonlightCool', '/VolumetricFog', '/WideShot'],
      priority: 'core'
    },
    {
      cmd: '/MoonlightCool',
      category: 'Lighting, Atmosphere & Weather',
      shortDesc: 'Balanced cool blue-grey overcast moon fill so dark details read clearly',
      promptExpansion: 'balanced cool blue-grey overcast night moonlight fill illuminating every wall brick and fabric fold without crushed blacks',
      visualParams: { cssFilter: 'saturate(0.88) brightness(0.95) hue-rotate(-5deg)', webglPreset: 'moonlight_fill', ffmpegNote: 'colorbalance=bs=0.08:rs=-0.03' },
      tags: ['night', 'horror', 'mystery', '3d', 'outdoor', 'forest', 'moon'],
      conflictsWith: ['/GoldenHour', '/HighNoonSun'],
      pairsWellWith: ['/LanternLight', '/MatteFinish', '/RainyNight'],
      priority: 'enhancement'
    },
    {
      cmd: '/NeonSignGlow',
      category: 'Lighting, Atmosphere & Weather',
      shortDesc: 'Vibrant neon light spill reflecting across products, wet glass & metal',
      promptExpansion: 'vibrant glowing neon tube highlights reflecting across sleek surfaces and misty night air',
      visualParams: { cssFilter: 'saturate(1.25) contrast(1.12)', webglPreset: 'neon_spill', ffmpegNote: 'eq=saturation=1.25' },
      tags: ['neon', 'product', 'tech', 'cyber', 'night', 'ad'],
      conflictsWith: ['/VintageFilm', '/GoldenHour', '/FolkloreHorror'],
      pairsWellWith: ['/Cyberpunk', '/SpecularPop', '/Orbit360'],
      priority: 'core'
    },
    {
      cmd: '/RimLighting',
      category: 'Lighting, Atmosphere & Weather',
      shortDesc: 'Warm/cool edge separation tracing heads & shoulders from dark walls',
      promptExpansion: 'subtle warm lantern and cool doorway rim lighting separating character silhouettes, headveils, and shoulders cleanly from background walls',
      visualParams: { cssFilter: 'contrast(1.06)', webglPreset: 'rim_light', ffmpegNote: 'unsharp=5:5:0.5' },
      tags: ['horror', '3d', 'portrait', 'silhouette', 'drama', 'cinema'],
      conflictsWith: ['/ClinicalBright'],
      pairsWellWith: ['/LowKeyPortrait', '/LanternLight', '/Chiaroscuro'],
      priority: 'enhancement'
    },

    // 5) Camera Angles & Shot Framing
    {
      cmd: '/Vertical9x16',
      category: 'Camera Angles & Shot Framing',
      shortDesc: 'Mobile portrait 9:16 framing tailored for Reels, Shorts & vertical stories',
      promptExpansion: 'vertical 9:16 mobile framing with clean vertical architectural headroom and uncluttered lower third',
      visualParams: { cssFilter: 'none', webglPreset: 'aspect_9_16', ffmpegNote: 'scale=1080:1920' },
      tags: ['9:16', 'reels', 'shorts', 'vertical', 'mobile', 'tiktok'],
      conflictsWith: ['/AnamorphicWidescreen'],
      pairsWellWith: ['/CleanBottomSafeZone', '/JumpCut', '/SubtitleBoldCenter'],
      priority: 'core'
    },
    {
      cmd: '/AnamorphicWidescreen',
      category: 'Camera Angles & Shot Framing',
      shortDesc: 'Cinematic 16:9 / 2.39:1 widescreen framing with oval bokeh depth',
      promptExpansion: 'cinematic widescreen 16:9 composition with broad architectural parallax and anamorphic optical depth',
      visualParams: { cssFilter: 'contrast(1.04)', webglPreset: 'anamorphic_wide', ffmpegNote: 'scale=1920:1080' },
      tags: ['16:9', 'widescreen', 'cinema', 'movie', 'youtube', 'epic'],
      conflictsWith: ['/Vertical9x16', '/Academy4x3'],
      pairsWellWith: ['/SlowDollyIn', '/TealOrange', '/Cinestill800T'],
      priority: 'core'
    },
    {
      cmd: '/ThreeShot',
      category: 'Camera Angles & Shot Framing',
      shortDesc: 'Balanced framing showcasing three standing figures side-by-side',
      promptExpansion: 'symmetrical three-shot framing three standing figures side by side with equal full-body clarity',
      visualParams: { cssFilter: 'none', webglPreset: 'three_shot', ffmpegNote: 'none' },
      tags: ['three', 'trio', 'group', 'horror', 'women', 'symmetry', 'haveli'],
      conflictsWith: ['/ExtremeCloseUp'],
      pairsWellWith: ['/SymmetricalFrame', '/DoorwayThreshold', '/SymmetricalTrio'],
      priority: 'core'
    },
    {
      cmd: '/SymmetricalFrame',
      category: 'Camera Angles & Shot Framing',
      shortDesc: 'Dead-center mirror-balanced composition creating eerie architectural order',
      promptExpansion: 'dead-center symmetrical framing aligning doorway, flanking shuttered windows, lanterns, and figures in unsettling precision',
      visualParams: { cssFilter: 'none', webglPreset: 'symmetrical_cam', ffmpegNote: 'none' },
      tags: ['horror', 'symmetry', 'haveli', 'eerie', 'architecture', 'three'],
      conflictsWith: ['/DutchAngle', '/RuleOfThirds'],
      pairsWellWith: ['/SlowDollyIn', '/EerieSymmetry', '/ThreeShot'],
      priority: 'enhancement'
    },
    {
      cmd: '/MediumCloseUp',
      category: 'Camera Angles & Shot Framing',
      shortDesc: 'Chest-up framing emphasizing staring eyes, brow tension & dialogue',
      promptExpansion: 'intimate medium close-up chest-up framing spotlighting facial subsurface texture, staring eyes, and subtle brow tension',
      visualParams: { cssFilter: 'none', webglPreset: 'mcu_frame', ffmpegNote: 'none' },
      tags: ['dialogue', 'emotion', 'horror', 'face', 'comedy', 'tutorial'],
      conflictsWith: ['/ExtremeWideShot'],
      pairsWellWith: ['/EyeCatchlight', '/ShallowDepthOfField', '/SubtitleBoldCenter'],
      priority: 'core'
    },
    {
      cmd: '/LowAngle',
      category: 'Camera Angles & Shot Framing',
      shortDesc: 'Upward eye-level-below angle making characters appear imposing or eerie',
      promptExpansion: 'subtle low-angle upward perspective giving standing figures and doorway height an imposing ominous presence',
      visualParams: { cssFilter: 'none', webglPreset: 'low_angle', ffmpegNote: 'none' },
      tags: ['horror', 'villain', 'hero', 'action', 'dramatic'],
      conflictsWith: ['/HighAngle', '/BirdsEyeView'],
      pairsWellWith: ['/SlowDollyIn', '/RimLighting', '/Moody'],
      priority: 'enhancement'
    },
    {
      cmd: '/DutchAngle',
      category: 'Camera Angles & Shot Framing',
      shortDesc: 'Tilted horizon line evoking psychological dread or sudden shock',
      promptExpansion: 'subtle tilted Dutch angle horizon creating psychological disorientation and sudden suspense tension',
      visualParams: { cssFilter: 'none', webglPreset: 'dutch_tilt', ffmpegNote: 'rotate=0.07' },
      tags: ['horror', 'shock', 'chaos', 'thriller', 'action'],
      conflictsWith: ['/SymmetricalFrame', '/LockedHorizon'],
      pairsWellWith: ['/HandheldShaky', '/RedBlack', '/SfxBassDrop'],
      priority: 'enhancement'
    },
    {
      cmd: '/CleanBottomSafeZone',
      category: 'Camera Angles & Shot Framing',
      shortDesc: 'Leaves uncluttered lower-third space for crisp overlay subtitles',
      promptExpansion: 'composition leaving uncluttered dark lower foreground safe space so crisp overlay subtitles read cleanly without covering faces',
      visualParams: { cssFilter: 'none', webglPreset: 'safe_zone_bottom', ffmpegNote: 'none' },
      tags: ['9:16', 'reels', 'subtitles', 'caption', 'shorts', 'tutorial'],
      conflictsWith: [],
      pairsWellWith: ['/Vertical9x16', '/NoTextBakedIn', '/SubtitleBoldCenter'],
      priority: 'polish'
    },

    // 6) Camera Movement & Lens Effects
    {
      cmd: '/SlowDollyIn',
      category: 'Camera Movement & Lens Effects',
      shortDesc: 'Gentle 2–4% forward camera push-in building quiet dread or intimacy',
      promptExpansion: 'smooth 2-to-4 percent slow forward dolly camera push-in gliding steadily closer to build gripping suspense',
      visualParams: { cssFilter: 'none', webglPreset: 'dolly_in_slow', ffmpegNote: 'zoompan=z=min(zoom+0.001,1.04)' },
      tags: ['horror', 'mystery', 'drama', '3d', 'cinema', 'tension', 'haveli'],
      conflictsWith: ['/StaticTripod', '/WhipPan'],
      pairsWellWith: ['/SymmetricalFrame', '/DarkVignette', '/Cinematic24fps'],
      priority: 'core'
    },
    {
      cmd: '/CreepingZoom',
      category: 'Camera Movement & Lens Effects',
      shortDesc: 'Imperceptible slow optical tighten deepening subconscious horror dread',
      promptExpansion: 'imperceptibly slow creeping optical zoom tightening steadily onto wide staring eyes and doorway depth',
      visualParams: { cssFilter: 'none', webglPreset: 'creeping_zoom', ffmpegNote: 'zoompan=z=zoom+0.0008' },
      tags: ['horror', 'suspense', 'shadow', 'ghost', 'thriller'],
      conflictsWith: ['/StaticTripod', '/CrashZoom'],
      pairsWellWith: ['/UnblinkingStare', '/SfxRiser', '/RainyNight'],
      priority: 'enhancement'
    },
    {
      cmd: '/CrashZoom',
      category: 'Camera Movement & Lens Effects',
      shortDesc: 'Sudden rapid punch-in zoom for comedic shock or sudden horror reveal',
      promptExpansion: 'snappy aggressive optical crash zoom punching straight onto the character face at the moment of shock or punchline',
      visualParams: { cssFilter: 'none', webglPreset: 'crash_zoom', ffmpegNote: 'zoompan=z=1.25' },
      tags: ['comedy', 'funny', 'shock', 'reels', 'ad', 'battery', 'punchline'],
      conflictsWith: ['/SlowDollyIn', '/StaticTripod'],
      pairsWellWith: ['/JumpCut', '/PunchInCut', '/VibrantPop'],
      priority: 'core'
    },
    {
      cmd: '/HandheldShaky',
      category: 'Camera Movement & Lens Effects',
      shortDesc: 'Urgent organic camera tremor conveying panic, chase, or chaos',
      promptExpansion: 'urgent handheld camera shake with organic micro-tremor conveying immediate panic and physical chase energy',
      visualParams: { cssFilter: 'none', webglPreset: 'handheld_shaky', ffmpegNote: 'deshake' },
      tags: ['horror', 'chase', 'action', 'panic', 'foundfootage'],
      conflictsWith: ['/StaticTripod', '/SymmetricalFrame', '/LockedHorizon'],
      pairsWellWith: ['/FoundFootage', '/WhipPan', '/CameraShakeImpact'],
      priority: 'core'
    },
    {
      cmd: '/Orbit360',
      category: 'Camera Movement & Lens Effects',
      shortDesc: 'Smooth circular 3D showcase arc revolving around hero product/subject',
      promptExpansion: 'smooth circular orbital camera arc sweeping gracefully around the hero subject showing 3D sculptural depth',
      visualParams: { cssFilter: 'none', webglPreset: 'orbit_arc', ffmpegNote: 'none' },
      tags: ['product', 'ad', 'neon', '3d', 'showcase', 'tech'],
      conflictsWith: ['/StaticTripod', '/SymmetricalFrame'],
      pairsWellWith: ['/NeonSignGlow', '/Cyberpunk', '/SpecularPop'],
      priority: 'core'
    },
    {
      cmd: '/WhipPan',
      category: 'Camera Movement & Lens Effects',
      shortDesc: 'Fast swish-pan directional motion blur linking energetic scenes',
      promptExpansion: 'fast energetic horizontal whip pan with directional motion blur bridging beats dynamically',
      visualParams: { cssFilter: 'none', webglPreset: 'whip_pan', ffmpegNote: 'tblend=all_mode=average' },
      tags: ['reels', 'fast', 'comedy', 'action', 'tips', 'transition'],
      conflictsWith: ['/StaticTripod', '/SlowDollyIn'],
      pairsWellWith: ['/JumpCut', '/TightenCut', '/BeatSync'],
      priority: 'enhancement'
    },
    {
      cmd: '/StaticTripod',
      category: 'Camera Movement & Lens Effects',
      shortDesc: 'Locked-off tripod frame highlighting internal subtle rain & figure motion',
      promptExpansion: 'rock-steady locked tripod frame allowing internal flickering lanterns, rain streaks, and swaying garlands to breathe',
      visualParams: { cssFilter: 'none', webglPreset: 'static_tripod', ffmpegNote: 'none' },
      tags: ['tutorial', 'explainer', 'static', 'horror', 'still'],
      conflictsWith: ['/HandheldShaky', '/WhipPan', '/Orbit360'],
      pairsWellWith: ['/CleanBottomSafeZone', '/SubtleBreathing'],
      priority: 'enhancement'
    },

    // 7) Realism, Style & Horror/Cinematic Staging
    {
      cmd: '/PleatedDrapery',
      category: 'Realism, Style & Horror/Cinematic Staging',
      shortDesc: 'Sculpted vertical gown pleats, cowl folds & self-shadowed fabric weight',
      promptExpansion: 'deeply sculpted fluted gown pleats, heavy neck cowl ribs, draped striped shoulder ribbons, and natural gravity fabric folds',
      visualParams: { cssFilter: 'none', webglPreset: 'pleated_fabric_ao', ffmpegNote: 'none' },
      tags: ['3d', 'gown', 'women', 'ghoonghat', 'ghagra', 'horror', 'cloth'],
      conflictsWith: ['/FlatVector'],
      pairsWellWith: ['/3DCGIMatte', '/AmbientOcclusion', '/WeatheredWalls'],
      priority: 'enhancement'
    },
    {
      cmd: '/WeatheredWalls',
      category: 'Realism, Style & Horror/Cinematic Staging',
      shortDesc: 'Taupe brick cracks, dampness patina & matte slate-teal concrete texture',
      promptExpansion: 'weathered taupe-brown plastered brick masonry with subtle dampness stains above matte slate-teal lower concrete wainscoting',
      visualParams: { cssFilter: 'contrast(1.04)', webglPreset: 'weathered_masonry', ffmpegNote: 'unsharp=5:5:0.4' },
      tags: ['haveli', 'brick', 'wall', 'horror', '3d', 'architecture', 'outdoor'],
      conflictsWith: ['/MinimalWhite'],
      pairsWellWith: ['/RainyNight', '/LanternLight', '/3DCGIMatte'],
      priority: 'enhancement'
    },
    {
      cmd: '/UnblinkingStare',
      category: 'Realism, Style & Horror/Cinematic Staging',
      shortDesc: 'Eerie wide staring eyes with visible sclera & subtle brow tension',
      promptExpansion: 'wide staring eyes with crisp visible white sclera, glossy catchlights, subtle brow furrow tension, and eerie motionless stillness',
      visualParams: { cssFilter: 'none', webglPreset: 'horror_stare', ffmpegNote: 'none' },
      tags: ['horror', 'scary', 'clay', 'women', 'shadow', 'ghost', 'three'],
      conflictsWith: ['/ClosedEyes'],
      pairsWellWith: ['/ThreeShot', '/SlowDollyIn', '/EyeCatchlight'],
      priority: 'enhancement'
    },
    {
      cmd: '/DoorwayThreshold',
      category: 'Realism, Style & Horror/Cinematic Staging',
      shortDesc: 'Frames central figure against cool grey-blue mist in open double doors',
      promptExpansion: 'open cobalt blue wooden double doors with dark rivets framing a misty grey-blue interior doorway threshold behind the center figure',
      visualParams: { cssFilter: 'none', webglPreset: 'doorway_mist', ffmpegNote: 'none' },
      tags: ['haveli', 'door', 'horror', 'mystery', 'three', 'threshold'],
      conflictsWith: [],
      pairsWellWith: ['/VolumetricFog', '/SymmetricalFrame', '/LanternLight'],
      priority: 'core'
    },
    {
      cmd: '/FolkloreHorror',
      category: 'Realism, Style & Horror/Cinematic Staging',
      shortDesc: 'Traditional courtyard architecture, marigold garlands & eerie suspense',
      promptExpansion: 'authentic South Asian folklore horror courtyard staging with swaying mustard-and-burgundy marigold garlands, shuttered windows, and eerie night hush',
      visualParams: { cssFilter: 'contrast(1.06)', webglPreset: 'folklore_haveli', ffmpegNote: 'none' },
      tags: ['horror', 'bhoot', 'chudail', 'haveli', 'village', 'folklore', 'kaka'],
      conflictsWith: ['/Cyberpunk', '/SciFiHardSurface'],
      pairsWellWith: ['/RainyNight', '/LanternLight', '/3DCGIMatte'],
      priority: 'core'
    },
    {
      cmd: '/NoTextBakedIn',
      category: 'Realism, Style & Horror/Cinematic Staging',
      shortDesc: 'Keeps generated frames text-free so crisp 2D subtitles render cleanly',
      promptExpansion: 'completely clean image surface free of any baked-in distorted letters so separate high-contrast 2D subtitles overlay crisply',
      visualParams: { cssFilter: 'none', webglPreset: 'no_baked_text', ffmpegNote: 'none' },
      tags: ['subtitle', 'caption', 'hud', 'clean', '9:16', '16:9'],
      conflictsWith: [],
      pairsWellWith: ['/CleanBottomSafeZone', '/SubtitleBoldCenter'],
      priority: 'polish'
    },
    {
      cmd: '/Cinematic24fps',
      category: 'Realism, Style & Horror/Cinematic Staging',
      shortDesc: 'Authentic 24fps film cadence for sculptural Blender CGI feel',
      promptExpansion: 'smooth 24 frames-per-second theatrical motion cadence with gentle temporal consistency and organic film weight',
      visualParams: { cssFilter: 'none', webglPreset: 'cadence_24fps', ffmpegNote: 'fps=24' },
      tags: ['24fps', '3d', 'blender', 'cinema', 'horror', 'film'],
      conflictsWith: ['/FrameInterpolate60'],
      pairsWellWith: ['/3DCGIMatte', '/SlowDollyIn', '/FilmGrainFine'],
      priority: 'polish'
    },

    // 8) Video Editing, Pacing & Post-Production
    {
      cmd: '/HookFirst3Sec',
      category: 'Video Editing, Pacing & Post-Production',
      shortDesc: 'Front-loads the most gripping shot & bold caption in opening 3 seconds',
      promptExpansion: 'striking opening hook framing the strongest mystery/comedy reveal and bold highlight caption in the first 3 seconds',
      visualParams: { cssFilter: 'none', webglPreset: 'hook_3sec', ffmpegNote: 'none' },
      tags: ['reels', 'shorts', 'viral', 'hook', 'horror', 'comedy', 'ad', 'tips'],
      conflictsWith: ['/SlowFadeIntro'],
      pairsWellWith: ['/Vertical9x16', '/SubtitleBoldCenter', '/SfxBassDrop'],
      priority: 'core'
    },
    {
      cmd: '/JumpCut',
      category: 'Video Editing, Pacing & Post-Production',
      shortDesc: 'Snappy social-media jump cuts removing dead air for fast retention',
      promptExpansion: 'fast-paced snappy jump-cut editing rhythm maintaining high viewer retention for comedy, explainers, and short reels',
      visualParams: { cssFilter: 'none', webglPreset: 'jump_cut', ffmpegNote: 'none' },
      tags: ['reels', 'fast', 'tips', 'comedy', 'funny', 'ad', 'shorts', 'tutorial'],
      conflictsWith: ['/CrossDissolve', '/SeamlessLoopFade'],
      pairsWellWith: ['/TightenCut', '/CrashZoom', '/VibrantPop'],
      priority: 'core'
    },
    {
      cmd: '/TightenCut',
      category: 'Video Editing, Pacing & Post-Production',
      shortDesc: 'Trims scene beats by 20–30% for punchy, zero-drag pacing',
      promptExpansion: 'tightened high-retention cut timing trimming dead pauses so every beat hits crisply',
      visualParams: { cssFilter: 'none', webglPreset: 'tighten_cut', ffmpegNote: 'setpts=0.85*PTS' },
      tags: ['reels', 'fast', 'tips', 'ad', 'battery', 'tutorial'],
      conflictsWith: [],
      pairsWellWith: ['/JumpCut', '/BeatSync', '/WhipPan'],
      priority: 'enhancement'
    },
    {
      cmd: '/SubtitleBoldCenter',
      category: 'Video Editing, Pacing & Post-Production',
      shortDesc: 'Centered bottom HUD captions with #F5C518 warm yellow keyword pop',
      promptExpansion: 'crisp centered bottom subtitle overlay with bold white sans-serif typography, soft drop shadow, and warm yellow (#F5C518) highlight keyword sync',
      visualParams: { cssFilter: 'none', webglPreset: 'hud_subtitle_yellow', ffmpegNote: 'subtitles' },
      tags: ['subtitle', 'caption', 'hud', 'reels', 'horror', 'comedy', 'tutorial'],
      conflictsWith: [],
      pairsWellWith: ['/CleanBottomSafeZone', '/NoTextBakedIn', '/AutoDucking'],
      priority: 'core'
    },
    {
      cmd: '/SfxRiser',
      category: 'Video Editing, Pacing & Post-Production',
      shortDesc: 'Swelling horror tension audio riser building into dramatic cuts',
      promptExpansion: 'swelling low-end horror tension riser synced to slow camera push-in building toward reveal impact',
      visualParams: { cssFilter: 'none', webglPreset: 'sfx_riser', ffmpegNote: 'afade=in' },
      tags: ['horror', 'suspense', 'audio', 'riser', 'thriller', 'mystery'],
      conflictsWith: [],
      pairsWellWith: ['/SlowDollyIn', '/FoleyRainAmbience', '/SfxBassDrop'],
      priority: 'enhancement'
    },
    {
      cmd: '/FoleyRainAmbience',
      category: 'Video Editing, Pacing & Post-Production',
      shortDesc: 'Spatial rainfall, wet footsteps & subtle eerie bass drone sound bed',
      promptExpansion: 'layered spatial rainfall foley, damp stone footsteps, flickering lantern crackle, and subtle eerie night drone bed',
      visualParams: { cssFilter: 'none', webglPreset: 'foley_rain', ffmpegNote: 'loudnorm=I=-14' },
      tags: ['rain', 'horror', 'night', 'audio', 'foley', 'haveli', 'barish'],
      conflictsWith: ['/HighKeyPortrait'],
      pairsWellWith: ['/RainyNight', '/SfxRiser', '/AutoDucking'],
      priority: 'enhancement'
    },
    {
      cmd: '/BeatSync',
      category: 'Video Editing, Pacing & Post-Production',
      shortDesc: 'Syncs visual cuts & punch zooms tightly onto musical drum beats',
      promptExpansion: 'rhythmic edit timing locking scene cuts and punch zooms directly onto musical downbeats',
      visualParams: { cssFilter: 'none', webglPreset: 'beat_sync', ffmpegNote: 'none' },
      tags: ['reels', 'fast', 'music', 'ad', 'product', 'neon', 'action'],
      conflictsWith: ['/StaticTripod'],
      pairsWellWith: ['/WhipPan', '/JumpCut', '/PunchyContrast'],
      priority: 'enhancement'
    },
    {
      cmd: '/ExportH264Web',
      category: 'Video Editing, Pacing & Post-Production',
      shortDesc: 'Crisp high-bitrate MP4 mastering tuned for web, Reels & YouTube',
      promptExpansion: 'clean high-bitrate MP4 H.264 mastering with balanced -14 LUFS audio and artifact-free sharpness',
      visualParams: { cssFilter: 'none', webglPreset: 'export_mp4_web', ffmpegNote: '-c:v libx264 -crf 18 -movflags +faststart' },
      tags: ['export', 'mp4', 'web', '4k', '1080p', 'polish'],
      conflictsWith: [],
      pairsWellWith: ['/Cinematic24fps', '/SubtitleBoldCenter'],
      priority: 'polish'
    }
  ];

  // =========================================================================
  // 2. DATABASE STATE, PERSISTENCE & JSON/CSV BULK IMPORTER
  // =========================================================================
  function normalizeCmdName(raw) {
    let s = String(raw || '').trim().replace(/\s+/g, '');
    if (!s) return '';
    if (!s.startsWith('/')) s = '/' + s;
    return s;
  }

  function normalizeCategory(raw) {
    const low = String(raw || '').trim().toLowerCase();
    for (const c of CATEGORIES) {
      if (c.toLowerCase() === low) return c;
    }
    if (low.includes('color') || low.includes('palette')) return CATEGORIES[0];
    if (low.includes('contrast') || low.includes('exposure') || low.includes('dynamic')) return CATEGORIES[1];
    if (low.includes('film') || low.includes('texture') || low.includes('emulation')) return CATEGORIES[2];
    if (low.includes('light') || low.includes('weather') || low.includes('atmosphere')) return CATEGORIES[3];
    if (low.includes('angle') || low.includes('framing') || low.includes('composition')) return CATEGORIES[4];
    if (low.includes('movement') || low.includes('lens') || low.includes('optic')) return CATEGORIES[5];
    if (low.includes('realism') || low.includes('horror') || low.includes('staging') || low.includes('style')) return CATEGORIES[6];
    if (low.includes('edit') || low.includes('pacing') || low.includes('post') || low.includes('transition')) return CATEGORIES[7];
    return CATEGORIES[6];
  }

  function sanitizeCommandObj(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const cmd = normalizeCmdName(raw.cmd || raw.command || raw.name);
    if (!cmd || cmd.length < 2) return null;
    const shortDesc = String(raw.shortDesc || raw.desc || raw.effect || cmd.slice(1)).trim();
    const promptExpansion = String(raw.promptExpansion || raw.expansion || shortDesc).trim();
    const vp = (raw.visualParams && typeof raw.visualParams === 'object') ? raw.visualParams : {};
    const splitList = val => Array.isArray(val)
      ? val.map(x => String(x || '').trim()).filter(Boolean)
      : String(val || '').split(/[|,;]+/).map(x => x.trim()).filter(Boolean);
    const pr = String(raw.priority || 'enhancement').trim().toLowerCase();
    return {
      cmd,
      category: normalizeCategory(raw.category),
      shortDesc,
      promptExpansion,
      visualParams: {
        cssFilter: String(vp.cssFilter || raw.cssFilter || 'none'),
        webglPreset: String(vp.webglPreset || raw.webglPreset || cmd.slice(1).toLowerCase()),
        ffmpegNote: String(vp.ffmpegNote || raw.ffmpegNote || 'none')
      },
      tags: splitList(raw.tags).map(t => t.toLowerCase()),
      conflictsWith: splitList(raw.conflictsWith).map(normalizeCmdName).filter(Boolean),
      pairsWellWith: splitList(raw.pairsWellWith).map(normalizeCmdName).filter(Boolean),
      priority: ['core', 'enhancement', 'polish'].includes(pr) ? pr : 'enhancement',
      isCustom: Boolean(raw.isCustom)
    };
  }

  function readLs(key, fallback) {
    try {
      if (typeof localStorage === 'undefined') return fallback;
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeLs(key, val) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(key, JSON.stringify(val));
      }
    } catch {}
  }

  function loadCustomCommands() {
    const raw = readLs(STORAGE_KEYS.CUSTOM_COMMANDS, []);
    return Array.isArray(raw) ? raw.map(sanitizeCommandObj).filter(Boolean) : [];
  }

  function getFavoritesSet() {
    const raw = readLs(STORAGE_KEYS.FAVORITES, []);
    return new Set(Array.isArray(raw) ? raw.map(c => normalizeCmdName(c).toLowerCase()) : []);
  }

  function toggleFavorite(cmdName) {
    const norm = normalizeCmdName(cmdName);
    const favs = getFavoritesSet();
    const low = norm.toLowerCase();
    if (favs.has(low)) favs.delete(low);
    else favs.add(low);
    writeLs(STORAGE_KEYS.FAVORITES, Array.from(favs));
    return favs.has(low);
  }

  function recordRecentCommand(cmdName) {
    const norm = normalizeCmdName(cmdName);
    if (!norm) return [];
    const cur = readLs(STORAGE_KEYS.RECENT, []);
    const next = [norm, ...(Array.isArray(cur) ? cur.filter(x => x.toLowerCase() !== norm.toLowerCase()) : [])].slice(0, 18);
    writeLs(STORAGE_KEYS.RECENT, next);
    return next;
  }

  function getRecentCommands() {
    const cur = readLs(STORAGE_KEYS.RECENT, []);
    return Array.isArray(cur) ? cur : [];
  }

  function getImportedPacksMeta() {
    const raw = readLs(STORAGE_KEYS.IMPORTED_PACKS, []);
    return Array.isArray(raw) ? raw : [];
  }

  function getAllCommands() {
    const byKey = new Map();
    STARTER_COMMANDS.forEach(c => {
      const s = sanitizeCommandObj(c);
      if (s) byKey.set(s.cmd.toLowerCase(), s);
    });
    loadCustomCommands().forEach(c => {
      byKey.set(c.cmd.toLowerCase(), { ...c, isCustom: true });
    });
    return Array.from(byKey.values());
  }

  function findCommand(nameOrCmd) {
    const norm = normalizeCmdName(nameOrCmd).toLowerCase();
    if (!norm) return null;
    return getAllCommands().find(c => c.cmd.toLowerCase() === norm) || null;
  }

  function parseCsvRows(csvText) {
    const rows = [];
    let row = [], cell = '', inQuotes = false;
    const txt = String(csvText || '').replace(/\r\n/g, '\n');
    for (let i = 0; i < txt.length; i++) {
      const ch = txt[i];
      if (ch === '"') {
        if (inQuotes && txt[i + 1] === '"') { cell += '"'; i++; }
        else inQuotes = !inQuotes;
      } else if (ch === ',' && !inQuotes) {
        row.push(cell.trim()); cell = '';
      } else if (ch === '\n' && !inQuotes) {
        row.push(cell.trim());
        if (row.some(Boolean)) rows.push(row);
        row = []; cell = '';
      } else {
        cell += ch;
      }
    }
    if (cell.trim() || row.length) {
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
    }
    return rows;
  }

  function importCommandPack(rawInput, packName = 'Custom Pack') {
    let parsedList = [];
    const txt = typeof rawInput === 'string' ? rawInput.trim() : '';
    if (Array.isArray(rawInput)) {
      parsedList = rawInput;
    } else if (rawInput && typeof rawInput === 'object' && Array.isArray(rawInput.commands)) {
      parsedList = rawInput.commands;
    } else if (txt.startsWith('[') || txt.startsWith('{')) {
      const j = JSON.parse(txt);
      parsedList = Array.isArray(j) ? j : (Array.isArray(j.commands) ? j.commands : [j]);
    } else if (txt) {
      const rows = parseCsvRows(txt);
      if (rows.length >= 2) {
        const hdr = rows[0].map(h => h.toLowerCase().replace(/\s+/g, ''));
        for (let r = 1; r < rows.length; r++) {
          const obj = {};
          rows[r].forEach((val, ci) => {
            const k = hdr[ci] || `col${ci}`;
            if (k.includes('cmd') || k === 'slashcommand' || k === 'command') obj.cmd = val;
            else if (k.includes('cat')) obj.category = val;
            else if (k.includes('short') || k.includes('effect') || k.includes('desc')) obj.shortDesc = val;
            else if (k.includes('expan') || k.includes('prompt')) obj.promptExpansion = val;
            else if (k.includes('tag')) obj.tags = val;
            else if (k.includes('conflict')) obj.conflictsWith = val;
            else if (k.includes('pair')) obj.pairsWellWith = val;
            else if (k.includes('prior')) obj.priority = val;
            else if (k.includes('css')) obj.cssFilter = val;
            else if (k.includes('webgl')) obj.webglPreset = val;
            else if (k.includes('ffmpeg')) obj.ffmpegNote = val;
          });
          if (!obj.cmd && rows[r][0]) obj.cmd = rows[r][0];
          if (!obj.shortDesc && rows[r][1]) obj.shortDesc = rows[r][1];
          parsedList.push(obj);
        }
      }
    }

    const sanitized = parsedList.map(item => sanitizeCommandObj({ ...item, isCustom: true })).filter(Boolean);
    if (!sanitized.length) {
      throw new Error('No valid slash commands found in the imported JSON/CSV pack.');
    }

    const existingCustom = loadCustomCommands();
    const map = new Map();
    existingCustom.forEach(c => map.set(c.cmd.toLowerCase(), c));
    sanitized.forEach(c => map.set(c.cmd.toLowerCase(), c));
    writeLs(STORAGE_KEYS.CUSTOM_COMMANDS, Array.from(map.values()));

    const packs = getImportedPacksMeta().filter(p => p.name !== packName);
    packs.unshift({ name: packName, count: sanitized.length, importedAt: Date.now() });
    writeLs(STORAGE_KEYS.IMPORTED_PACKS, packs.slice(0, 15));

    return { importedCount: sanitized.length, totalCommands: getAllCommands().length, commands: sanitized };
  }

  function addCustomCommand(cmdObj) {
    const clean = sanitizeCommandObj({ ...cmdObj, isCustom: true });
    if (!clean) throw new Error('Invalid slash command definition.');
    const existing = loadCustomCommands().filter(c => c.cmd.toLowerCase() !== clean.cmd.toLowerCase());
    existing.unshift(clean);
    writeLs(STORAGE_KEYS.CUSTOM_COMMANDS, existing);
    return clean;
  }

  function deleteCustomCommand(cmdName) {
    const low = normalizeCmdName(cmdName).toLowerCase();
    const next = loadCustomCommands().filter(c => c.cmd.toLowerCase() !== low);
    writeLs(STORAGE_KEYS.CUSTOM_COMMANDS, next);
    return next.length;
  }

  // =========================================================================
  // 3. HELPER: EXTRACT / INSERT / CONFLICT-CHECK ACTIVE COMMANDS IN TEXT
  // =========================================================================
  function extractSlashCommands(text) {
    const matches = String(text || '').match(/(?:^|\s)(\/[A-Za-z][A-Za-z0-9_]{1,40})/g) || [];
    const seen = new Set();
    const out = [];
    matches.forEach(m => {
      const tok = m.trim();
      const key = tok.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        const def = findCommand(tok);
        out.push(def ? def.cmd : tok);
      }
    });
    return out;
  }

  function checkConflictsAndOverload(activeCmds) {
    const resolved = activeCmds.map(c => findCommand(c) || sanitizeCommandObj({ cmd: c, shortDesc: c, category: CATEGORIES[6] })).filter(Boolean);
    const conflicts = [];
    const seenPairs = new Set();

    for (let i = 0; i < resolved.length; i++) {
      for (let j = i + 1; j < resolved.length; j++) {
        const a = resolved[i];
        const b = resolved[j];
        const aCon = a.conflictsWith.map(x => x.toLowerCase());
        const bCon = b.conflictsWith.map(x => x.toLowerCase());
        if (aCon.includes(b.cmd.toLowerCase()) || bCon.includes(a.cmd.toLowerCase())) {
          const pk = [a.cmd, b.cmd].sort().join('|');
          if (!seenPairs.has(pk)) {
            seenPairs.add(pk);
            conflicts.push({
              cmdA: a.cmd,
              cmdB: b.cmd,
              reason: `${a.cmd} conflicts with ${b.cmd} (contradictory lighting/exposure/framing)`
            });
          }
        }
      }
    }

    const lookCategories = new Set([CATEGORIES[0], CATEGORIES[1], CATEGORIES[2], CATEGORIES[3], CATEGORIES[6]]);
    const lookCount = resolved.filter(c => lookCategories.has(c.category)).length;
    const overload = lookCount > 5;

    return {
      activeCount: resolved.length,
      lookCount,
      overload,
      overloadMessage: overload ? `Too many look tags (${lookCount} stacked) may muddy colors — recommended max 3–5.` : '',
      conflicts,
      hasIssues: conflicts.length > 0 || overload
    };
  }

  // =========================================================================
  // 4. MODE A (OFFLINE SCORING) + MODE B (PLUGGABLE LLM HOOK) SMART ADVISOR
  // =========================================================================
  const GENRE_KEYWORD_RULES = [
    {
      genre: 'Horror / Mystery',
      pattern: /\b(horror|scary|ghost|bhoot|chudail|daayan|haunted|haveli|blood|shadow|shadows|dark|daravni|kaka|nightmare|creepy|scream|unblinking)\b/i,
      boostTags: ['horror', 'mystery', 'shadow', 'night', 'haveli', 'thriller', 'dark'],
      seedCombo: ['/RainyNight', '/MidnightIndigo', '/LanternLight', '/SlowDollyIn', '/SfxRiser']
    },
    {
      genre: 'Rain & Storm',
      pattern: /\b(rain|rainy|barish|baaris|storm|wet|puddle|thunder|drizzle|monsoon)\b/i,
      boostTags: ['rain', 'barish', 'night', 'fog', 'foley'],
      seedCombo: ['/RainyNight', '/VolumetricFog', '/FoleyRainAmbience']
    },
    {
      genre: '3D CGI / Stylized',
      pattern: /\b(3d|cgi|blender|clay|unreal|octane|ghoonghat|ghagra|fluted|pleated|pbr|sculpted)\b/i,
      boostTags: ['3d', 'cgi', 'blender', 'clay', 'pleated', '24fps'],
      seedCombo: ['/3DCGIMatte', '/MatteFinish', '/AmbientOcclusion', '/Cinematic24fps']
    },
    {
      genre: 'Comedy / Fast Ad',
      pattern: /\b(funny|comedy|joke|laugh|hasna|battery|ad|commercial|product|sale|discount|meme|prank)\b/i,
      boostTags: ['comedy', 'funny', 'ad', 'battery', 'reels', 'fast'],
      seedCombo: ['/VibrantPop', '/HighKeyPortrait', '/CrashZoom', '/JumpCut']
    },
    {
      genre: 'Reels / Fast Tips',
      pattern: /\b(reels|shorts|tiktok|tips|tricks|hack|tutorial|fast|steps|top 3|top 5|minutes?)\b/i,
      boostTags: ['reels', 'shorts', 'tips', 'fast', 'vertical', 'hook'],
      seedCombo: ['/Vertical9x16', '/HookFirst3Sec', '/JumpCut', '/SubtitleBoldCenter']
    },
    {
      genre: 'Vintage / 1990s Retro',
      pattern: /\b(vintage|retro|1990|90s|1980|80s|nostalgia|old|memory|flashback|tape|vhs|childhood)\b/i,
      boostTags: ['vintage', '1990s', 'retro', 'vhs'],
      seedCombo: ['/VintageFilm', '/VHSTape', '/FilmGrainFine']
    },
    {
      genre: 'Winter / Snow',
      pattern: /\b(snow|winter|barf|cold|frost|ice|freezing|shimla|mountain)\b/i,
      boostTags: ['snow', 'winter', 'barf', 'cold'],
      seedCombo: ['/SnowfallGentle', '/MoonlightCool', '/VolumetricFog']
    },
    {
      genre: 'Neon / Tech Product',
      pattern: /\b(neon|cyber|tech|futuristic|product|gaming|gpu|phone|watch|glow|led)\b/i,
      boostTags: ['neon', 'product', 'tech', 'cyber'],
      seedCombo: ['/Cyberpunk', '/NeonSignGlow', '/Orbit360', '/BeatSync']
    }
  ];

  function analyzeOfflineRecommendations(inputPayload = {}) {
    const text = String(inputPayload.text || '').trim();
    const style = String(inputPayload.style || '').trim();
    const ratio = String(inputPayload.aspectRatio || '9:16').trim();
    const duration = Number(inputPayload.duration || 0);
    const active = new Set((inputPayload.activeCommands || []).map(c => c.toLowerCase()));
    const combinedProbe = `${text} ${style} ${ratio}`.toLowerCase();

    const matchedGenres = [];
    const boostTagWeights = new Map();
    const seedBonus = new Set();

    GENRE_KEYWORD_RULES.forEach(rule => {
      if (rule.pattern.test(combinedProbe)) {
        matchedGenres.push(rule.genre);
        rule.boostTags.forEach(t => boostTagWeights.set(t, (boostTagWeights.get(t) || 0) + 4));
        rule.seedCombo.forEach(c => seedBonus.add(c.toLowerCase()));
      }
    });

    // Token matches from user script directly
    const words = combinedProbe.split(/[^a-z0-9:]+/).filter(w => w.length >= 2);
    const allCmds = getAllCommands();

    const scored = allCmds.map(cmd => {
      let score = cmd.priority === 'core' ? 2 : (cmd.priority === 'enhancement' ? 1 : 0);
      if (seedBonus.has(cmd.cmd.toLowerCase())) score += 8;
      cmd.tags.forEach(tag => {
        if (boostTagWeights.has(tag)) score += boostTagWeights.get(tag);
        if (words.includes(tag)) score += 5;
        else if (combinedProbe.includes(tag)) score += 3;
      });
      if (ratio === '9:16' && (cmd.cmd === '/Vertical9x16' || cmd.cmd === '/CleanBottomSafeZone')) score += 6;
      if (ratio === '16:9' && cmd.cmd === '/AnamorphicWidescreen') score += 6;
      if (/3d|clay|cgi|blender/i.test(style) && (cmd.cmd === '/3DCGIMatte' || cmd.cmd === '/AmbientOcclusion' || cmd.cmd === '/Cinematic24fps')) score += 7;
      if (duration > 0 && duration <= 25 && (cmd.cmd === '/HookFirst3Sec' || cmd.cmd === '/TightenCut')) score += 4;
      if (active.has(cmd.cmd.toLowerCase())) score += 0.5;
      return { cmd, score };
    }).sort((a, b) => b.score - a.score);

    // Pick top compatible commands per bucket while avoiding conflictsWith
    const picked = [];
    const hasConflictWithPicked = candidate => picked.some(p => {
      const cA = p.conflictsWith.map(x => x.toLowerCase());
      const cB = candidate.conflictsWith.map(x => x.toLowerCase());
      return cA.includes(candidate.cmd.toLowerCase()) || cB.includes(p.cmd.toLowerCase());
    });

    const coreCats = new Set([CATEGORIES[0], CATEGORIES[1], CATEGORIES[2], CATEGORIES[3], CATEGORIES[6]]);
    const camCats = new Set([CATEGORIES[4], CATEGORIES[5]]);
    const editCats = new Set([CATEGORIES[7]]);

    const coreLook = [];
    const cameraMovement = [];
    const editingPacing = [];

    for (const item of scored) {
      const c = item.cmd;
      if (hasConflictWithPicked(c)) continue;
      if (coreCats.has(c.category) && coreLook.length < 3) {
        coreLook.push(c);
        picked.push(c);
      } else if (camCats.has(c.category) && cameraMovement.length < 2) {
        cameraMovement.push(c);
        picked.push(c);
      } else if (editCats.has(c.category) && editingPacing.length < 2) {
        editingPacing.push(c);
        picked.push(c);
      }
      if (coreLook.length >= 3 && cameraMovement.length >= 2 && editingPacing.length >= 2) break;
    }

    // Balanced 4-command One-Click Pack (strictly 3-5 compatible commands!)
    const applyPack = [];
    if (coreLook[0]) applyPack.push(coreLook[0]);
    if (coreLook[1]) applyPack.push(coreLook[1]);
    if (cameraMovement[0]) applyPack.push(cameraMovement[0]);
    if (editingPacing[0]) applyPack.push(editingPacing[0]);
    if (applyPack.length < 3 && coreLook[2]) applyPack.push(coreLook[2]);

    return {
      source: 'offline_mode_a',
      detectedGenres: matchedGenres.length ? matchedGenres : ['General Storytelling'],
      coreLook,
      cameraMovement,
      editingPacing,
      applyPack: applyPack.slice(0, 5)
    };
  }

  /**
   * Mode B: Optional LLM API Hook (falls back gracefully to Mode A if no key or offline).
   * Host app can override/pass `apiCaller(inputPayload)` to invoke OpenRouter/Gemini/etc.
   */
  async function getAIRecommendations(inputPayload = {}, apiCaller = null) {
    const offline = analyzeOfflineRecommendations(inputPayload);
    if (typeof apiCaller !== 'function') return offline;
    try {
      const aiRes = await apiCaller(inputPayload, offline);
      if (!aiRes || typeof aiRes !== 'object') return offline;
      const resolveArr = arr => (Array.isArray(arr) ? arr.map(x => findCommand(typeof x === 'string' ? x : x?.cmd)).filter(Boolean) : []);
      const coreLook = resolveArr(aiRes.coreLook);
      const cameraMovement = resolveArr(aiRes.cameraMovement);
      const editingPacing = resolveArr(aiRes.editingPacing);
      if (!coreLook.length && !cameraMovement.length && !editingPacing.length) return offline;
      const mergedCore = coreLook.length ? coreLook.slice(0, 3) : offline.coreLook;
      const mergedCam = cameraMovement.length ? cameraMovement.slice(0, 2) : offline.cameraMovement;
      const mergedEdit = editingPacing.length ? editingPacing.slice(0, 2) : offline.editingPacing;
      const combined = [...mergedCore.slice(0, 2), ...mergedCam.slice(0, 1), ...mergedEdit.slice(0, 1)];
      // Enforce conflict guard
      const safePack = [];
      combined.forEach(cand => {
        const conflict = safePack.some(p =>
          p.conflictsWith.map(x => x.toLowerCase()).includes(cand.cmd.toLowerCase()) ||
          cand.conflictsWith.map(x => x.toLowerCase()).includes(p.cmd.toLowerCase())
        );
        if (!conflict && safePack.length < 5) safePack.push(cand);
      });
      return {
        source: 'llm_hybrid_mode_b',
        detectedGenres: Array.isArray(aiRes.detectedGenres) && aiRes.detectedGenres.length ? aiRes.detectedGenres : offline.detectedGenres,
        coreLook: mergedCore,
        cameraMovement: mergedCam,
        editingPacing: mergedEdit,
        applyPack: safePack
      };
    } catch {
      return offline;
    }
  }

  // =========================================================================
  // 5. "WHAT'S MISSING IN YOUR VIDEO" 8-POINT AUDIT CHECKLIST
  // =========================================================================
  function auditMissingElements(inputPayload = {}) {
    const text = String(inputPayload.text || '').trim();
    const style = String(inputPayload.style || '').trim();
    const ratio = String(inputPayload.aspectRatio || '9:16').trim();
    const active = extractSlashCommands(text).map(c => c.toLowerCase());
    const low = `${text} ${style}`.toLowerCase();

    const items = [
      {
        id: 'aspect_safe_zone',
        label: 'Aspect Ratio & Safe Zone',
        ok: ratio === '9:16'
          ? (/safe\s*zone|lower third|bottom caption|clean bottom|uncluttered/i.test(low) || active.includes('/cleanbottomsafezone'))
          : (/16:9|9:16|widescreen|vertical|safe zone/i.test(low) || active.includes('/anamorphicwidescreen') || active.includes('/vertical9x16')),
        warn: ratio === '9:16'
          ? 'Vertical 9:16 video needs uncluttered bottom safe-zone clearance for captions.'
          : 'Aspect ratio framing & action-safe margins are not anchored in the prompt.',
        fixLabel: '+ Add Bottom Safe-Zone Cue',
        fixAddition: ratio === '9:16'
          ? '/Vertical9x16 /CleanBottomSafeZone (keep bottom 20% unobstructed for crisp 2D captions)'
          : '/AnamorphicWidescreen (frame key characters safely inside central 16:9 composition)'
      },
      {
        id: 'style_anchor',
        label: 'Visual Style Anchor',
        ok: /\b(3d|cgi|blender|clay|photorealistic|anime|cartoon|2d|stylized|pbr|octanerender)\b/i.test(low) || active.includes('/3dcgiamatte') || active.includes('/3dcgimatte') || active.includes('/vintagefilm') || active.includes('/foundfootage'),
        warn: 'No explicit visual medium selected (3D CGI, photorealistic, anime, or 2D cartoon).',
        fixLabel: '+ Anchor 3D CGI Style',
        fixAddition: '/3DCGIMatte /MatteFinish (semi-realistic Blender 3D CGI aesthetic, matte clay-fabric shaders, zero 2D cartoon lines)'
      },
      {
        id: 'lighting_mood',
        label: 'Lighting & Time of Day',
        ok: /\b(night|daylight|golden hour|sunset|sunrise|lantern|neon|overcast|moonlight|candle|lamp|shadow|dark|bright|morning|twilight)\b/i.test(low)
          || active.some(c => ['/rainynight','/goldenhour','/brightdaylight','/lanternlight','/moonlightcool','/neonsignglow','/lowkeyportrait','/highkeyportrait'].includes(c)),
        warn: 'Missing explicit lighting direction, time of day, or practical light source.',
        fixLabel: '+ Add Lighting Setup',
        fixAddition: '/MoonlightCool /LanternLight (cool overcast night fill paired with warm flickering lamp rim highlights)'
      },
      {
        id: 'camera_motion',
        label: 'Camera Motion & Lens',
        ok: /\b(dolly|push-in|push in|pan|tilt|zoom|orbit|handheld|tracking|tripod|crane|shake|shaky|aerial|drone|wide|close-up|closeup)\b/i.test(low)
          || active.some(c => ['/slowdollyin','/creepingzoom','/crashzoom','/handheldshaky','/orbit360','/whippan','/statictripod'].includes(c)),
        warn: 'Static scene detected — no camera push-in, pan, orbit, or handheld motion specified.',
        fixLabel: '+ Add Slow Camera Motion',
        fixAddition: '/SlowDollyIn (subtle 2–4% smooth forward camera push-in to keep the shot dynamic)'
      },
      {
        id: 'atmosphere_vfx',
        label: 'Weather / Atmosphere / VFX',
        ok: /\b(rain|fog|mist|smoke|dust|particle|particles|bokeh|snow|sparks|ripple|ripples|vignette|grain|glow)\b/i.test(low)
          || active.some(c => ['/rainynight','/volumetricfog','/snowfallgentle','/filmgrainfine','/darkvignette'].includes(c)),
        warn: 'No atmospheric VFX layer (fog, rain streaks, dust motes, ripples, or film grain).',
        fixLabel: '+ Add Atmospheric VFX',
        fixAddition: '/VolumetricFog /FilmGrainFine (subtle drifting doorway mist, micro particles, and soft organic film grain)'
      },
      {
        id: 'audio_sfx',
        label: 'Audio / SFX & Music Cues',
        ok: /\b(audio|music|bgm|sfx|sound|ambience|ambient|drone|riser|rain sound|voiceover|narration|heartbeat|whisper|footsteps)\b/i.test(low)
          || active.some(c => ['/sfxriser','/foleyrainambience'].includes(c)),
        warn: 'No sound design, BGM mood, ambient rain/drone, or voiceover pacing cues.',
        fixLabel: '+ Add Audio & SFX Cues',
        fixAddition: '/FoleyRainAmbience /SfxRiser (subtle ambient rainfall, low suspense bass drone, and timed tension riser)'
      },
      {
        id: 'subtitle_overlay',
        label: 'Subtitle / Caption Overlay',
        ok: /\b(subtitle|subtitles|caption|captions|hud|overlay|hinglish|hindi|english text|highlight)\b/i.test(low)
          || active.some(c => ['/subtitleboldcenter','/notextbakedin'].includes(c)),
        warn: 'Specify separate 2D caption overlay & keyword highlight so text is not garbled in AI frames.',
        fixLabel: '+ Add Clean 2D Subtitle Rule',
        fixAddition: '/NoTextBakedIn /SubtitleBoldCenter (keep AI frames text-free; render crisp bottom 2D overlay subtitles with #F5C518 yellow keyword highlight)'
      },
      {
        id: 'character_consistency',
        label: 'Character / Wardrobe Lock',
        ok: /\b(gown|saree|ghagra|ghoonghat|suit|coat|uniform|dress|outfit|wardrobe|identical|same face|consistent|gold cuff|cowl|hat|glasses|moustache)\b/i.test(low),
        warn: 'No wardrobe/facial consistency note found for keeping multi-scene cast identical.',
        fixLabel: '+ Add Cast Consistency Lock',
        fixAddition: '(maintain consistent facial structure, identical wardrobe colors, accessories, and scale across every scene)'
      }
    ];

    const passedCount = items.filter(i => i.ok).length;
    return {
      scorePct: Math.round((passedCount / items.length) * 100),
      passedCount,
      totalCount: items.length,
      items
    };
  }

  // =========================================================================
  // 6. SMART FINAL PROMPT & TECHNICAL METADATA COMPILER
  // =========================================================================
  function compileFinalPrompt(rawText, opts = {}) {
    const raw = String(rawText || '').trim();
    const keepRawTags = Boolean(opts.rawMode);
    const activeTags = extractSlashCommands(raw);
    const acceptedAdditions = Array.isArray(opts.acceptedAdditions) ? opts.acceptedAdditions : [];

    // Also inspect acceptedAdditions for any extra slash tags
    const extraFromFixes = [];
    const proseFixes = [];
    acceptedAdditions.forEach(add => {
      const aStr = String(add || '').trim();
      if (!aStr) return;
      extractSlashCommands(aStr).forEach(t => extraFromFixes.push(t));
      const stripped = aStr.replace(/(?:^|\s)\/[A-Za-z][A-Za-z0-9_]{1,40}/g, '').replace(/[()]/g, '').trim();
      if (stripped) proseFixes.push(stripped);
    });

    const allCmdNames = Array.from(new Set([...activeTags, ...extraFromFixes]));
    const cmdDefs = allCmdNames.map(c => findCommand(c)).filter(Boolean);

    // Build clean English prompt by stripping raw slash tags (unless rawMode) & expanding each command
    let cleanStoryBody = raw.replace(/(?:^|\s)\/[A-Za-z][A-Za-z0-9_]{1,40}/g, ' ').replace(/\s{2,}/g, ' ').trim();
    const expansions = cmdDefs.map(d => d.promptExpansion).filter(Boolean);

    const parts = [];
    if (cleanStoryBody) parts.push(cleanStoryBody);
    if (expansions.length) parts.push(`Visual & Production Direction: ${expansions.join('; ')}.`);
    if (proseFixes.length) parts.push(`Production Safeguards: ${proseFixes.join('; ')}.`);
    if (keepRawTags && allCmdNames.length) parts.push(`Active Tags: ${allCmdNames.join(' ')}`);

    const compiledPrompt = parts.join('\n\n').trim();

    // Merge Technical Filter Metadata
    const cssFilters = cmdDefs.map(d => d.visualParams?.cssFilter).filter(f => f && f !== 'none');
    const webglPresets = cmdDefs.map(d => d.visualParams?.webglPreset).filter(Boolean);
    const ffmpegNotes = cmdDefs.map(d => d.visualParams?.ffmpegNote).filter(f => f && f !== 'none');

    const audit = checkConflictsAndOverload(allCmdNames);

    return {
      rawText: raw,
      activeCommands: allCmdNames,
      resolvedCommands: cmdDefs,
      compiledPrompt,
      technicalMeta: {
        cssFilter: cssFilters.length ? cssFilters.join(' ') : 'none',
        webglPresets,
        ffmpegChain: ffmpegNotes.length ? ffmpegNotes.join(',') : 'copy'
      },
      lint: audit
    };
  }

  return {
    CATEGORIES,
    STARTER_COMMANDS,
    getAllCommands,
    findCommand,
    toggleFavorite,
    getFavoritesSet,
    recordRecentCommand,
    getRecentCommands,
    getImportedPacksMeta,
    importCommandPack,
    addCustomCommand,
    deleteCustomCommand,
    extractSlashCommands,
    checkConflictsAndOverload,
    analyzeOfflineRecommendations,
    getAIRecommendations,
    auditMissingElements,
    compileFinalPrompt
  };
});
