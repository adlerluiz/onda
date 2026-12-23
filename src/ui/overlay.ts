import { getCurrentWindow } from '@tauri-apps/api/window';
import type {
  PlayerSnapshot,
  ProviderId,
  SceneManifest,
  SceneParamValue,
} from '@music-visualizer/protocol';
import { APP_NAME } from '../core/brand';
import logoHeaderUrl from '../assets/logo-header.png';
import { InteractiveWaveBackground } from './wave-bg';
import { hasSeenOnboarding, OnboardingModal } from './onboarding';
import { CommandPalette, PALETTE_ICONS, paletteShortcutLabel, type PaletteCommand } from './command-palette';
import { sceneName, sceneOptionLabel, sceneParamLabel } from '../core/scene-labels';
import { flashPopover, PopoverTooltipController, setPopover } from './popover';
import { bridge, isTauriEnvironment, type AppearanceSettings, type AudioCaptureStatus, type ConnectedDevice, type GeneralSettings, type InstalledPluginInfo, type IntegrationSettings, type McpInfo, type PendingPairingRequest, type PlaybackSettings, type PluginManifest, type SavedInsight, type ShortcutSettings, type SupportedLocale, type TelemetryDashboard, type WebProviderInfo, type WebviewViewState } from '../core/bridge';
import type { PluginActionOptions } from '../core/plugins';
import { actionTitle, ActionRegistry, ONDA_SOURCE, pluginActionId } from '../core/actions';
import { HeaderActions } from './header-actions';
import { PluginInstallDialog } from './plugin-install-dialog';
import { HotkeySettings } from './hotkey-settings';
import samplePluginManifestRaw from '../assets/sample-plugin/manifest.json?raw';
import samplePluginEntryRaw from '../assets/sample-plugin/index.js?raw';
import { getLocale, normalizeLocale, onLocaleChange, setLocale, SUPPORTED_LOCALES, t, type TranslationKey } from '../core/i18n';
import type { StoreState } from '../core/store';
import { updater, type UpdaterState } from '../core/updater';

interface ProviderBrandMeta {
  accent: string;
  accentSoft: string;
  subtitle: string;
  iconSvg: string;
}

const PROVIDER_BRANDS: Record<string, ProviderBrandMeta> = {
  spotify: {
    accent: '#1DB954',
    accentSoft: 'rgba(29, 185, 84, 0.16)',
    subtitle: 'open.spotify.com',
    iconSvg: `<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z"/></svg>`,
  },
  youtube: {
    accent: '#FF0033',
    accentSoft: 'rgba(255, 0, 51, 0.16)',
    subtitle: 'www.youtube.com',
    iconSvg: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><path fill="currentColor" d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814z"/><path fill="#ffffff" d="M9.545 15.568V8.432L15.818 12l-6.273 3.568z"/></svg>`,
  },
  'youtube-music': {
    accent: '#FF2D55',
    accentSoft: 'rgba(255, 45, 85, 0.16)',
    subtitle: 'music.youtube.com',
    iconSvg: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="12" fill="currentColor"/><path fill="#ffffff" d="M12 19.104c-3.924 0-7.104-3.18-7.104-7.104S8.076 4.896 12 4.896s7.104 3.18 7.104 7.104-3.18 7.104-7.104 7.104zm0-13.332c-3.432 0-6.228 2.796-6.228 6.228S8.568 18.228 12 18.228s6.228-2.796 6.228-6.228S15.432 5.772 12 5.772zM9.684 15.54V8.46L15.816 12l-6.132 3.54z"/></svg>`,
  },
  'apple-music': {
    accent: '#FA243C',
    accentSoft: 'rgba(250, 36, 60, 0.16)',
    subtitle: 'music.apple.com',
    iconSvg: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><rect x="3" y="3" width="18" height="18" rx="4" fill="#ffffff"/><path fill="currentColor" d="M23.994 6.124a9.23 9.23 0 00-.24-2.19c-.317-1.31-1.062-2.31-2.18-3.043a5.022 5.022 0 00-1.877-.726 10.496 10.496 0 00-1.564-.15c-.04-.003-.083-.01-.124-.013H5.986c-.152.01-.303.017-.455.026-.747.043-1.49.123-2.193.4-1.336.53-2.3 1.452-2.865 2.78-.192.448-.292.925-.363 1.408-.056.392-.088.785-.1 1.18 0 .032-.007.062-.01.093v12.223c.01.14.017.283.027.424.05.815.154 1.624.497 2.373.65 1.42 1.738 2.353 3.234 2.801.42.127.856.187 1.293.228.555.053 1.11.06 1.667.06h11.03a12.5 12.5 0 001.57-.1c.822-.106 1.596-.35 2.295-.81a5.046 5.046 0 001.88-2.207c.186-.42.293-.87.37-1.324.113-.675.138-1.358.137-2.04-.002-3.8 0-7.595-.003-11.393zm-6.423 3.99v5.712c0 .417-.058.827-.244 1.206-.29.59-.76.962-1.388 1.14-.35.1-.706.157-1.07.173-.95.045-1.773-.6-1.943-1.536a1.88 1.88 0 011.038-2.022c.323-.16.67-.25 1.018-.324.378-.082.758-.153 1.134-.24.274-.063.457-.23.51-.516a.904.904 0 00.02-.193c0-1.815 0-3.63-.002-5.443a.725.725 0 00-.026-.185c-.04-.15-.15-.243-.304-.234-.16.01-.318.035-.475.066-.76.15-1.52.303-2.28.456l-2.325.47-1.374.278c-.016.003-.032.01-.048.013-.277.077-.377.203-.39.49-.002.042 0 .086 0 .13-.002 2.602 0 5.204-.003 7.805 0 .42-.047.836-.215 1.227-.278.64-.77 1.04-1.434 1.233-.35.1-.71.16-1.075.172-.96.036-1.755-.6-1.92-1.544-.14-.812.23-1.685 1.154-2.075.357-.15.73-.232 1.108-.31.287-.06.575-.116.86-.177.383-.083.583-.323.6-.714v-.15c0-2.96 0-5.922.002-8.882 0-.123.013-.25.042-.37.07-.285.273-.448.546-.518.255-.066.515-.112.774-.165.733-.15 1.466-.296 2.2-.444l2.27-.46c.67-.134 1.34-.27 2.01-.403.22-.043.442-.088.663-.106.31-.025.523.17.554.482.008.073.012.148.012.223.002 1.91.002 3.822 0 5.732z"/></svg>`,
  },
  'amazon-music': {
    accent: '#00A8E1',
    accentSoft: 'rgba(0, 168, 225, 0.16)',
    subtitle: 'music.amazon.com',
    iconSvg: `<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path d="M14.8454 9.4083c-1.3907 1.0194-3.405 1.563-5.1424 1.563a9.333 9.333 0 0 1-6.2768-2.3835c-.1313-.117-.0143-.277.1415-.1846a12.693 12.693 0 0 0 6.285 1.6574c1.5384 0 3.2348-.318 4.7917-.9764.2359-.0985.4328.1538.203.324h-.002zm.5784-.6564c-.1784-.2257-1.1753-.1087-1.6225-.0554-.1374.0164-.158-.1026-.0349-.1867.796-.5558 2.0984-.3958 2.2502-.2092.1539.1867-.041 1.4872-.7856 2.1087-.1149.0964-.2236.0451-.1723-.082.1682-.4165.5436-1.3498.3651-1.5754zm-1.5917-4.1702v-.5394c0-.082.0615-.1375.1374-.1375h2.4348c.078 0 .1395.0554.1395.1354v.4636c0 .078-.0656.1805-.1846.3405L15.0997 6.635c.4677-.0102.9641.0595 1.3887.2974.0964.0534.123.1334.1292.2113v.5744c0 .082-.0882.1723-.1784.123a2.8163 2.8163 0 0 0-2.5723.0062c-.0861.0451-.1743-.0451-.1743-.1251v-.5477c0-.0882.002-.238.0902-.3713l1.4626-2.0881h-1.2718c-.078 0-.1415-.0534-.1436-.1354l.002.002zm4.808-.7466c1.0995 0 1.6944.9395 1.6944 2.1333 0 1.1528-.6564 2.0676-1.6943 2.0676-1.079 0-1.6656-.9395-1.6656-2.1087 0-1.1774.5948-2.0922 1.6656-2.0922zm.0062.7713c-.5456 0-.5805.7384-.5805 1.202 0 .4615-.0061 1.4481.5744 1.4481.5743 0 .601-.7958.601-1.282 0-.318-.0144-.6994-.1108-1.001-.082-.2625-.2482-.3671-.4841-.3671zm-6.008 3.3414c-.0493.041-.1395.0451-.1744.0164-.2543-.1949-.4246-.4923-.4246-.4923-.4061.4123-.6954.5374-1.2225.5374-.6215 0-1.1077-.3835-1.1077-1.1486a1.2512 1.2512 0 0 1 .7897-1.2041c.402-.1764.9641-.2072 1.3928-.2564 0 0 .0349-.4615-.0902-.6297a.521.521 0 0 0-.4164-.1908c-.2728 0-.5395.1477-.5928.4328-.0144.082-.0739.1518-.1395.1436L9.945 5.08a.1292.1292 0 0 1-.1108-.1537c.1641-.8657.9498-1.1282 1.6554-1.1282.361 0 .8307.0964 1.1158.3671.359.3344.3262.7795.3262 1.2677v1.1487c0 .3446.1436.4964.279.681.0471.0677.0574.1477-.002.197-.1519.125-.5703.4881-.5703.4881zm-.7467-1.7969v-.16c-.5353 0-1.1015.115-1.1015.7426 0 .318.1662.5333.4513.5333.2051 0 .3938-.1272.5128-.3344.1436-.2564.1374-.4943.1374-.7815zM2.9278 7.948c-.0472.041-.1375.045-.1723.0163-.2544-.1949-.4246-.4923-.4246-.4923-.4082.4123-.6954.5374-1.2226.5374-.6235 0-1.1076-.3835-1.1076-1.1486a1.2512 1.2512 0 0 1 .7897-1.2041c.402-.1764.964-.2072 1.3928-.2564 0 0 .0348-.4615-.0903-.6297a.521.521 0 0 0-.4164-.1908c-.2748 0-.5395.1477-.5928.4328-.0143.082-.0759.1518-.1395.1436L.2345 5.08a.1292.1292 0 0 1-.1087-.1537c.162-.8657.9497-1.1282 1.6553-1.1282.361 0 .8308.0964 1.1159.3671.359.3344.324.7795.324 1.2677v1.1487c0 .3446.1437.4964.279.681.0472.0677.0575.1477-.002.197-.1518.125-.5702.4881-.5702.4881zm-.7446-1.797v-.16c-.5354 0-1.1015.115-1.1015.7426 0 .318.164.5333.4512.5333.2052 0 .3939-.1272.5128-.3344.1436-.2564.1375-.4943.1375-.7815zm2.9127-.3343v2.002a.1379.1379 0 0 1-.1395.1374H4.218a.1374.1374 0 0 1-.1395-.1374v-3.766a.1379.1379 0 0 1 .1395-.1375h.6913a.1374.1374 0 0 1 .1374.1374v.482h.0143c.1805-.4758.519-.6994.9744-.6994.4636 0 .7528.2236.962.6995a1.0523 1.0523 0 0 1 1.0215-.6995c.3118 0 .6502.1272.8574.4143.236.318.1867.7795.1867 1.1857v2.3855c0 .076-.0636.1354-.1436.1354H8.181a.1374.1374 0 0 1-.1334-.1354v-2.004c0-.16.0144-.558-.0205-.7077-.0554-.2564-.2215-.3282-.4369-.3282a.4923.4923 0 0 0-.441.3118c-.076.1908-.0698.5087-.0698.724v2.0041c0 .076-.0635.1354-.1435.1354h-.7385a.1374.1374 0 0 1-.1333-.1354v-2.004c0-.4226.0677-1.042-.4574-1.042-.5334 0-.5128.603-.5128 1.042h.002zm16.8077 2.002a.1374.1374 0 0 1-.1374.1374h-.7405a.1374.1374 0 0 1-.1374-.1374v-3.766a.1374.1374 0 0 1 .1374-.1375h.683c.0821 0 .1396.0636.1396.1067v.5764h.0143c.2051-.517.4964-.7631 1.0092-.7631.3323 0 .6564.119.8636.4451.1928.3036.1928.8123.1928 1.1774V7.837a.1395.1395 0 0 1-.1415.119h-.7426a.1395.1395 0 0 1-.1313-.119V5.552c0-.763-.2933-.7856-.4635-.7856-.197 0-.357.1538-.4246.2953a1.7025 1.7025 0 0 0-.1231.722l.002 2.0349zM.1914 20.0582c-.1271 0-.1907-.0615-.1907-.1907v-4.4491c0-.1272.0636-.1908.1907-.1908H.616c.0616 0 .1129.0144.1477.039.0349.0246.0595.0738.0718.1436l.0575.3035c.6133-.4184 1.2102-.6276 1.7907-.6276.5948 0 .9969.2256 1.2081.6769.6318-.4513 1.2636-.677 1.8954-.677.441 0 .7794.1231 1.0153.3693.236.2502.3549.603.3549 1.0584v3.3538c0 .1271-.0656.1907-.1928.1907h-.5641c-.1272 0-.1928-.0615-.1928-.1907v-3.085c0-.318-.0616-.5539-.1805-.7057-.1231-.1538-.3139-.2297-.5744-.2297-.4677 0-.9353.1436-1.4092.4307a.997.997 0 0 1 .0103.1416v3.448c0 .1272-.0636.1908-.1908.1908H3.297c-.1272 0-.1908-.0615-.1908-.1907v-3.085c0-.318-.0615-.5539-.1825-.7057-.1231-.1538-.3139-.2297-.5744-.2297-.4861 0-.9517.1395-1.399.4205v3.5999c0 .1271-.0615.1907-.1907.1907H.1914zm9.731.1436c-.4533 0-.8-.1272-1.044-.3815-.242-.2544-.3631-.6133-.3631-1.0769v-3.321c0-.1292.0615-.1927.1908-.1927h.564c.1293 0 .1929.0635.1929.1907v3.0215c0 .3425.0656.5948.201.7569.1333.162.3487.242.642.242.4595 0 .923-.1518 1.3887-.4574v-3.565c0-.1272.0615-.1908.1908-.1908h.564c.1293 0 .1929.0636.1929.1908v4.4511c0 .1252-.0636.1887-.1928.1887h-.4103c-.0636 0-.1149-.0123-.1497-.0369-.0349-.0266-.0575-.0738-.0718-.1436l-.0657-.3323c-.5948.437-1.204.6564-1.8297.6564zm5.4399 0c-.5374 0-1.0195-.0882-1.4461-.2666a.3754.3754 0 0 1-.158-.1047c-.0287-.039-.043-.0984-.043-.1805v-.2687c0-.1148.0369-.1723.1148-.1723.0452 0 .1231.0205.238.0575.4225.1333.8615.199 1.3128.199.3138 0 .5517-.0616.7138-.1806.164-.121.244-.2954.244-.523a.4923.4923 0 0 0-.1476-.3734 1.606 1.606 0 0 0-.5415-.285l-.8144-.3037c-.7097-.2605-1.0625-.7056-1.0625-1.3333 0-.4143.16-.7487.484-1.001.3221-.2543.7447-.3815 1.2677-.3815a3.487 3.487 0 0 1 1.2164.2195c.076.0246.1313.0574.1641.0985.0308.041.0472.1025.0472.1846v.2584c0 .1149-.041.1723-.123.1723a.8615.8615 0 0 1-.2216-.0472 3.5495 3.5495 0 0 0-1.0359-.1538c-.6112 0-.919.2072-.919.6195 0 .164.0514.2953.154.3897.1025.0964.3035.201.603.3159l.7466.2872c.3774.1436.6482.318.8144.519.1661.1989.2482.4574.2482.7753 0 .4513-.1682.8102-.5067 1.0769-.3385.2666-.7877.4-1.3497.4v.002zm3.0645-.1436c-.1272 0-.1928-.0615-.1928-.1907v-4.4491c0-.1272.0656-.1908.1928-.1908h.5641c.1272 0 .1928.0636.1928.1908v4.4511c0 .1251-.0656.1887-.1928.1887h-.564zm.2872-5.688c-.1846 0-.3303-.0513-.437-.1559a.558.558 0 0 1-.1579-.4143c0-.1724.0534-.3098.158-.4144a.5907.5907 0 0 1 .4369-.158c.1846 0 .3282.0534.4349.158.1066.1026.1579.242.1579.4144 0 .1702-.0513.3076-.158.4143-.1046.1026-.2502.1559-.4348.1559zm4.002 5.7926c-.7529 0-1.3293-.2133-1.7272-.642-.4-.4307-.599-1.0502-.599-1.8625 0-.8061.2052-1.4318.6175-1.8728.4102-.441.9948-.6625 1.7476-.6625.3446 0 .683.0615 1.0154.1825.0697.0247.119.0554.1477.0944s.043.1026.043.1908v.2564c0 .1271-.041.1907-.123.1907-.0329 0-.082-.0082-.1539-.0287a2.8307 2.8307 0 0 0-.7959-.1128c-.5353 0-.923.1333-1.1589.404s-.3528.6996-.3528 1.2924v.123c0 .5764.119 1.001.359 1.2718.24.2687.6174.404 1.1343.404.2666 0 .5538-.043.8615-.1332.0718-.0206.119-.0288.1436-.0288.082 0 .1251.0636.1251.1908v.2585c0 .082-.0123.1435-.039.1805-.0246.0369-.0759.0718-.1518.1025-.3138.1354-.6769.201-1.0933.201z"/></svg>`
  },
  tidal: {
    accent: '#00E5FF',
    accentSoft: 'rgba(0, 229, 255, 0.16)',
    subtitle: 'tidal.com',
    iconSvg: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><rect width="24" height="24" rx="5.5" fill="#000000"/><g transform="translate(3.6, 3.6) scale(0.7)"><path fill="#ffffff" d="M12.012 3.992L8.008 7.996 4.004 3.992 0 7.996 4.004 12l4.004-4.004L12.012 12l-4.004 4.004 4.004 4.004 4.004-4.004L12.012 12l4.004-4.004-4.004-4.004zM16.042 7.996l3.979-3.979L24 7.996l-3.979 3.979z"/></g></svg>`,
  },
  deezer: {
    accent: '#A238FF',
    accentSoft: 'rgba(162, 56, 255, 0.16)',
    subtitle: 'www.deezer.com',
    iconSvg: `<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path d="M.693 10.024c.381 0 .693-1.256.693-2.807 0-1.55-.312-2.807-.693-2.807C.312 4.41 0 5.666 0 7.217s.312 2.808.693 2.808ZM21.038 1.56c-.364 0-.684.805-.91 2.096C19.765 1.446 19.184 0 18.526 0c-.78 0-1.464 2.036-1.784 5-.312-2.158-.788-3.536-1.325-3.536-.745 0-1.386 2.704-1.62 6.472-.442-1.932-1.083-3.145-1.793-3.145s-1.35 1.213-1.793 3.145c-.242-3.76-.874-6.463-1.628-6.463-.537 0-1.013 1.378-1.325 3.535C6.938 2.036 6.262 0 5.474 0c-.658 0-1.247 1.447-1.602 3.665-.217-1.291-.546-2.105-.91-2.105-.675 0-1.221 2.807-1.221 6.272 0 3.466.546 6.273 1.221 6.273.277 0 .537-.476.736-1.273.32 2.928.996 4.938 1.776 4.938.606 0 1.143-1.204 1.507-3.11.251 3.622.875 6.195 1.602 6.195.46 0 .875-1.023 1.187-2.677C10.142 21.6 11 24 12.004 24c1.005 0 1.863-2.4 2.235-5.822.312 1.654.727 2.677 1.186 2.677.728 0 1.352-2.573 1.603-6.195.364 1.906.9 3.11 1.507 3.11.78 0 1.455-2.01 1.775-4.938.208.797.46 1.273.737 1.273.675 0 1.22-2.807 1.22-6.273-.008-3.457-.553-6.272-1.23-6.272ZM23.307 10.024c.381 0 .693-1.256.693-2.807 0-1.55-.312-2.807-.693-2.807-.381 0-.693 1.256-.693 2.807s.312 2.808.693 2.808Z"/></svg>`,
  },
  qobuz: {
    accent: '#38BDF8',
    accentSoft: 'rgba(56, 189, 248, 0.16)',
    subtitle: 'www.qobuz.com',
    iconSvg: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><rect width="24" height="24" rx="5.5" fill="#000000"/><g stroke="#ffffff" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="5.8" cy="12" r="2.4"/><path d="M8.2 12V18"/><path d="M10.6 6V12"/><circle cx="13" cy="12" r="2.4"/><path d="M17.6 9.6H20.8L17.6 14.4H20.8"/></g></svg>`,
  },
  soundcloud: {
    accent: '#FF5500',
    accentSoft: 'rgba(255, 85, 0, 0.16)',
    subtitle: 'soundcloud.com',
    iconSvg: `<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path d="M23.999 14.165c-.052 1.796-1.612 3.169-3.4 3.169h-8.18a.68.68 0 0 1-.675-.683V7.862a.747.747 0 0 1 .452-.724s.75-.513 2.333-.513a5.364 5.364 0 0 1 2.763.755 5.433 5.433 0 0 1 2.57 3.54c.282-.08.574-.121.868-.12.884 0 1.73.358 2.347.992s.948 1.49.922 2.373ZM10.721 8.421c.247 2.98.427 5.697 0 8.672a.264.264 0 0 1-.53 0c-.395-2.946-.22-5.718 0-8.672a.264.264 0 0 1 .53 0ZM9.072 9.448c.285 2.659.37 4.986-.006 7.655a.277.277 0 0 1-.55 0c-.331-2.63-.256-5.02 0-7.655a.277.277 0 0 1 .556 0Zm-1.663-.257c.27 2.726.39 5.171 0 7.904a.266.266 0 0 1-.532 0c-.38-2.69-.257-5.21 0-7.904a.266.266 0 0 1 .532 0Zm-1.647.77a26.108 26.108 0 0 1-.008 7.147.272.272 0 0 1-.542 0 27.955 27.955 0 0 1 0-7.147.275.275 0 0 1 .55 0Zm-1.67 1.769c.421 1.865.228 3.5-.029 5.388a.257.257 0 0 1-.514 0c-.21-1.858-.398-3.549 0-5.389a.272.272 0 0 1 .543 0Zm-1.655-.273c.388 1.897.26 3.508-.01 5.412-.026.28-.514.283-.54 0-.244-1.878-.347-3.54-.01-5.412a.283.283 0 0 1 .56 0Zm-1.668.911c.4 1.268.257 2.292-.026 3.572a.257.257 0 0 1-.514 0c-.241-1.262-.354-2.312-.023-3.572a.283.283 0 0 1 .563 0Z"/></svg>`,
  },
};

/**
 * Cores das fontes nas estatísticas. YouTube, YouTube Music e Apple Music têm marcas em
 * vermelhos quase iguais (e Qobuz/Amazon em azuis), então aqui cada uma ganha um tom próprio.
 */
const SOURCE_CHART_COLORS: Record<string, string> = {
  'youtube-music': '#ff3347',
  'apple-music': '#ff7fa3',
  youtube: '#c9c1d6',
  qobuz: '#6b7cff',
  local: '#f5b544',
};

function sourceChartColor(provider: string): string {
  return SOURCE_CHART_COLORS[provider] ?? PROVIDER_BRANDS[provider]?.accent ?? '#7c5cff';
}

/** Cor da barra nos gráficos de atividade: pico, movimento alto (a partir de 35% do pico) ou baixo. */
function activityBarTone(count: number, peak: number, isPeak: boolean): string {
  if (count === 0) return 'is-empty';
  if (isPeak) return 'is-peak';
  return count >= peak * 0.35 ? 'is-high' : 'is-low';
}

const HEART_FILLED_ICON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>`;
const SWITCH_ICON = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3l4 4-4 4"/><path d="M21 7H7"/><path d="M7 21l-4-4 4-4"/><path d="M3 17h14"/></svg>`;
const CUSTOM_VIEW_ICON = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12h3"/><path d="M7 8v8"/><path d="M12 4v16"/><path d="M17 8v8"/><path d="M22 12h-3"/></svg>`;
const SETTINGS_ICON = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`;
const PLAYER_VIEW_ICON = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M10 8.5v7l5.5-3.5z" fill="currentColor"/></svg>`;
const STATS_ICON = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>`;
const MINIPLAYER_ICON = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><rect x="11" y="11" width="9" height="6" rx="1" fill="currentColor" fill-opacity="0.25"/></svg>`;
const STAR_ICON = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;
const STAR_FILLED_ICON = `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;
const COPY_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/></svg>`;
const TRASH_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1L5 6"/><path d="M10 11v6M14 11v6"/></svg>`;
const CHECK_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 12.5 9.5 18 20 6.5"/></svg>`;
const DEVICE_PHONE_ICON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M11 18h2"/></svg>`;
const DEVICE_APP_ICON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>`;
const UNLINK_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18.84 12.25 1.72-1.71a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="m5.17 11.75-1.71 1.71a5 5 0 0 0 7.07 7.07l1.71-1.71"/><path d="M8 2v3M2 8h3M16 22v-3M22 16h-3"/></svg>`;
const REFRESH_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11A8 8 0 0 0 5.6 6.4L3 9"/><path d="M3 4v5h5"/><path d="M4 13a8 8 0 0 0 14.4 4.6L21 15"/><path d="M21 20v-5h-5"/></svg>`;
/** Linha de comando do modo stdio, com aspas por causa de espaços no caminho. */
function mcpStdioCommand(exe: string): string {
  return `"${exe}" --mcp`;
}

/** Configuração stdio: o assistente abre o Onda; token e porta vêm das configurações. */
function buildMcpStdioConfigJson(info: McpInfo): string {
  return JSON.stringify({ mcpServers: { onda: { command: info.command, args: ['--mcp'] } } }, null, 2);
}

const MOON_ICON = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;
const SLEEP_TIMER_OPTIONS = [15, 30, 60];
const WIN_MIN_ICON = `<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4"><line x1="2" y1="6" x2="10" y2="6"/></svg>`;
const WIN_MAX_ICON = `<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2" y="2" width="8" height="8" rx="1"/></svg>`;
const WIN_CLOSE_ICON = `<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><line x1="2.5" y1="2.5" x2="9.5" y2="9.5"/><line x1="9.5" y1="2.5" x2="2.5" y2="9.5"/></svg>`;
const FULLSCREEN_ENTER_ICON = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;
const FULLSCREEN_EXIT_ICON = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;
const DETACH_WINDOW_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`;
const IMMERSIVE_PREV_ICON = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polygon points="19 20 9 12 19 4 19 20"/><line x1="5" y1="19" x2="5" y2="5"/></svg>`;
const IMMERSIVE_PLAY_ICON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>`;
const IMMERSIVE_PAUSE_ICON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>`;
const IMMERSIVE_NEXT_ICON = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" y1="5" x2="19" y2="19"/></svg>`;
const IMMERSIVE_VOL_ICON = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;
const IMMERSIVE_MUTE_ICON = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`;

type SettingsTabId =
  | 'geral'
  | 'aparencia'
  | 'reproducao'
  | 'atalhos'
  | 'companion'
  | 'assistentes'
  | 'integracao'
  | 'plugins';

const SETTINGS_TAB_KEYWORDS: Partial<Record<SettingsTabId, string>> = {
  companion: 'celular phone qr parear pair dispositivos devices apps api',
  assistentes: 'ia ai mcp claude cursor assistente assistant',
};

const SETTINGS_TABS: Array<{ id: SettingsTabId; labelKey: TranslationKey; iconSvg: string }> = [
  {
    id: 'geral',
    labelKey: 'tabGeral',
    iconSvg: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>`,
  },
  {
    id: 'aparencia',
    labelKey: 'tabAparencia',
    iconSvg: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/></svg>`,
  },
  {
    id: 'reproducao',
    labelKey: 'tabReproducao',
    iconSvg: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"/></svg>`,
  },
  {
    id: 'atalhos',
    labelKey: 'tabAtalhos',
    iconSvg: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M8 12h.01M12 12h.01M16 12h.01M7 16h10"/></svg>`,
  },
  {
    id: 'companion',
    labelKey: 'tabCompanion',
    iconSvg: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h8"/><path d="M10 19v-3.96 3.15"/><path d="M7 19h5"/><rect width="6" height="10" x="16" y="12" rx="2"/></svg>`,
  },
  {
    id: 'assistentes',
    labelKey: 'tabAssistentes',
    iconSvg: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4"/><path d="M22 5h-4"/><path d="M4 17v2"/><path d="M5 18H3"/></svg>`,
  },
  {
    id: 'integracao',
    labelKey: 'tabIntegracao',
    iconSvg: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19.439 7.85c-.049.322.059.648.289.878l1.568 1.568c.47.47.706 1.087.706 1.704s-.235 1.233-.706 1.704l-1.611 1.611a.98.98 0 0 1-.837.276c-.47-.07-.802-.48-.968-.925a2.501 2.501 0 1 0-3.214 3.214c.446.166.855.497.925.968a.979.979 0 0 1-.276.837l-1.61 1.61a2.404 2.404 0 0 1-1.705.707 2.402 2.402 0 0 1-1.704-.706l-1.568-1.568a1.026 1.026 0 0 0-.877-.29c-.493.074-.84.504-1.02.968a2.5 2.5 0 1 1-3.237-3.237c.464-.18.894-.527.967-1.02a1.026 1.026 0 0 0-.289-.877l-1.568-1.568A2.402 2.402 0 0 1 1.998 12c0-.617.236-1.234.706-1.704L4.23 8.77c.24-.24.581-.353.917-.303.515.077.877.528 1.073 1.01a2.5 2.5 0 1 0 3.259-3.259c-.482-.196-.933-.558-1.01-1.073-.05-.336.062-.676.303-.917l1.525-1.525A2.402 2.402 0 0 1 12 1.998c.617 0 1.234.236 1.704.706l1.568 1.568c.23.23.556.338.877.29.493-.074.84-.504 1.02-.968a2.5 2.5 0 1 1 3.237 3.237c-.464.18-.894.527-.967 1.02Z"/></svg>`,
  },
  {
    id: 'plugins',
    labelKey: 'tabPlugins',
    iconSvg: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/></svg>`,
  },
];

export class OverlayUI {
  private root: HTMLElement;
  private headerBar: HTMLElement;
  private activeBadgeEl: HTMLButtonElement;
  /** Lista única de ações: barra do topo, menu "⋯" e paleta. Plugins também registram aqui. */
  readonly actions = new ActionRegistry();
  private headerActions: HeaderActions;
  private pluginInstallDialog!: PluginInstallDialog;
  private readonly hotkeySettings = new HotkeySettings();
  private handlingDeepLinks = false;
  private settingsBtn: HTMLButtonElement;
  private sleepTimerBtn!: HTMLButtonElement;
  private sleepTimerEndsAt: number | null = null;
  private sleepTimerSelect: HTMLSelectElement | null = null;
  private customViewSceneSelect!: HTMLSelectElement;
  private immersiveCornerActions!: HTMLDivElement;
  private immersiveMediaBar!: HTMLDivElement;
  private immersivePlayBtn!: HTMLButtonElement;
  private immersiveMuteBtn!: HTMLButtonElement;
  private immersiveVolumeSlider!: HTMLInputElement;
  private customViewDetachBtn!: HTMLButtonElement;
  private customViewFullscreenBtn!: HTMLButtonElement;
  private sceneTuneBtn!: HTMLButtonElement;
  private sceneTunePanel!: HTMLElement;
  private sceneTuneTitleEl!: HTMLSpanElement;
  private sceneTuneBodyEl!: HTMLDivElement;
  private sceneTuneCopyBtn!: HTMLButtonElement;
  private immersiveFullscreen = false;
  private sceneTuneOpen = false;
  private sceneTuneHovered = false;
  private sceneTuneRenderedId: string | null = null;
  private localSceneParams: Record<string, SceneParamValue> = {};
  private latestStoreState: StoreState | null = null;
  private lastShownErrorSeq = 0;
  private onCustomViewChange?: (open: boolean) => void;
  private onPreviewSceneState?: (snapshot: PlayerSnapshot) => void;
  private customViewOpen = false;
  private dashboardOpen = false;
  private onboardingOpen = false;
  private onboardingModal!: OnboardingModal;
  private immersiveFsIdleTimer: number | null = null;
  private immersiveCornerHovered = false;
  private immersiveMediaHovered = false;
  private immersiveVolumeDragging = false;
  private lastNonZeroVolume = 0.8;
  private readonly handleWindowPointerMove = (): void => {
    if (!this.customViewOpen) return;
    this.showImmersiveFullscreenBtn();
  };
  private readonly handleDashboardPointerDown = (event: PointerEvent): void => {
    if (!this.dashboardMenuOpen) return;
    const target = event.target as Node | null;
    if (target && !this.dashboardMenuWrap.contains(target)) {
      this.setDashboardMenuOpen(false);
    }
  };
  private readonly handleWindowKeyDown = (event: KeyboardEvent): void => {
    if (
      event.key.toLowerCase() === 'k' &&
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      !event.altKey
    ) {
      event.preventDefault();
      if (!event.repeat) this.toggleCommandPalette();
      return;
    }
    if (this.commandPalette.isOpen) {
      if (event.key === 'Escape') {
        event.preventDefault();
        this.commandPalette.close();
      }
      return;
    }
    if (event.key === 'Escape' && this.onboardingOpen) {
      event.preventDefault();
      this.onboardingModal.complete();
      return;
    }
    if (event.key === 'Escape' && this.dashboardOpen) {
      event.preventDefault();
      if (this.dashboardConfirmOpen) {
        this.setDashboardConfirmOpen(false);
      } else if (this.dashboardMenuOpen) {
        this.setDashboardMenuOpen(false);
      } else {
        void this.setDashboardOpen(false);
      }
      return;
    }
    if (!this.customViewOpen) return;
    if (event.key === 'Escape' && this.immersiveFullscreen) {
      event.preventDefault();
      void this.setImmersiveFullscreen(false);
    } else if (event.key === 'F11') {
      event.preventDefault();
      void this.setImmersiveFullscreen(!this.immersiveFullscreen);
    }
  };
  private readonly handleFullscreenChange = (): void => {
    if (isTauriEnvironment()) return;
    const active = Boolean(document.fullscreenElement);
    if (this.immersiveFullscreen !== active) {
      this.immersiveFullscreen = active;
      this.syncImmersiveFullscreenState();
    }
  };
  private pickerContainer: HTMLElement;
  private waveBg: InteractiveWaveBackground;
  private loadingScreen: HTMLElement;
  private loadingTextEl: HTMLElement;
  private isLoadingView = true;
  private cardsGridEl: HTMLDivElement;
  private settingsBackdrop: HTMLDivElement;
  private settingsTabButtons = new Map<SettingsTabId, HTMLButtonElement>();
  private settingsBodyEl: HTMLDivElement;
  private settingsTabPanels = new Map<SettingsTabId, HTMLDivElement>();
  private activeSettingsTab: SettingsTabId = 'geral';
  private defaultProviderSelect: HTMLSelectElement;
  private languageSelect!: HTMLSelectElement;
  private hideToTrayCheckbox!: HTMLInputElement;
  private notifyTrackCheckbox!: HTMLInputElement;
  private launchStartupCheckbox!: HTMLInputElement;
  private preventSleepCheckbox!: HTMLInputElement;
  private pageZoomSlider!: HTMLInputElement;
  private pageZoomValueEl!: HTMLButtonElement;
  private headerProviderIconOnlyCheckbox!: HTMLInputElement;
  private discordRpcCheckbox!: HTMLInputElement;
  private mcpCheckbox!: HTMLInputElement;
  private mcpCardEl!: HTMLDivElement;
  private mcpUrlEl!: HTMLDivElement;
  private mcpCommandEl!: HTMLDivElement;
  private mcpTokenEl!: HTMLSpanElement;
  private mcpInfo: McpInfo | null = null;
  private doubleTapPlayPauseCheckbox!: HTMLInputElement;
  private taskbarProgressCheckbox!: HTMLInputElement;
  private audioOutputSelect!: HTMLSelectElement;
  private mobileQualitySelect!: HTMLSelectElement;
  private audioOutputDevices: string[] = [];
  private audioCaptureNotice!: HTMLParagraphElement;
  private audioCaptureStatus: AudioCaptureStatus = 'ok';
  private unsubAudioCapture: (() => void) | null = null;
  private unsubUpdater: (() => void) | null = null;
  private updateBannerEl: HTMLDivElement | null = null;
  /** Versão cujo aviso a pessoa fechou com "Depois": não volta a aparecer nesta sessão. */
  private updateBannerDismissedFor: string | null = null;
  private commandPalette!: CommandPalette;
  private lastState: StoreState | null = null;
  private unsubPaletteRequested: (() => void) | null = null;
  private pluginWidgetsRoot!: HTMLDivElement;
  private toastContainer!: HTMLDivElement;
  private pluginsListEl!: HTMLDivElement;
  private installedPlugins: InstalledPluginInfo[] = [];
  private onPluginsChanged?: () => Promise<void>;
  private dashboardViewEl!: HTMLElement;
  private dashboardBodyEl!: HTMLDivElement;
  private dashboardSourcePillEl!: HTMLButtonElement;
  private dashboardProviderFilter: string | null = null;
  private dashboardRecentFilter: 'all' | 'completed' | 'skipped' | 'liked' = 'all';
  private dashboardRecentSearch = '';
  private dashboardRefreshTimer: number | null = null;
  private dashboardMenuWrap!: HTMLDivElement;
  private dashboardMenuEl!: HTMLDivElement;
  private dashboardMenuOpen = false;
  private dashboardConfirmBackdrop!: HTMLDivElement;
  private dashboardConfirmOpen = false;
  private dashboardPeriodDays: number | null = 30;
  private dashboardFilterButtons = new Map<number | null, HTMLButtonElement>();
  private dashboardData: TelemetryDashboard | null = null;
  private savedInsights: SavedInsight[] = [];
  private selectedInsightId: number | null = null;
  private insightExpanded = false;
  /** Aba ativa de cada card; fica aqui porque a página é refeita a cada atualização. */
  private dashboardTabs = { tracks: 0, artists: 0 };
  private insightDeleteArmed = false;
  private devicesListEl!: HTMLDivElement;
  private devicesSubtabs!: { bar: HTMLElement; select: (index: number) => void; setCount: (index: number, count: number) => void };
  private pairingQrEl!: HTMLDivElement;
  private pairingTitleEl!: HTMLDivElement;
  private pairingUrlEl!: HTMLDivElement;
  private pairingTokenEl!: HTMLSpanElement;
  private pendingPairingSectionEl!: HTMLDivElement;
  private pendingPairingListEl!: HTMLDivElement;
  private connectedDevices: ConnectedDevice[] = [];
  private pendingPairing: PendingPairingRequest[] = [];
  private currentPairingToken = '';
  private currentPairingDeviceName = '';
  private unsubPairingChanged: (() => void) | null = null;
  private unsubInsightsChanged: (() => void) | null = null;
  private unsubLocaleChanged: (() => void) | null = null;
  private popoverController: PopoverTooltipController;
  private translatableUpdaters: Array<() => void> = [];
  private activeLoadingProviderName: string | null = null;
  private hasPairingUrl = false;
  private settingsOpen = false;
  private providerStill!: HTMLImageElement;
  private occlusionSeq = 0;
  private startupAutoOpened = false;
  private generalSettings: GeneralSettings = {
    hideToTrayOnClose: false,
    notifyOnTrackChange: false,
    launchAtStartup: false,
    preventSleep: false,
    language: 'pt-BR',
  };
  private appearanceSettings: AppearanceSettings = {
    pageZoom: 1.0,
    headerProviderIconOnly: false,
  };
  private integrationSettings: IntegrationSettings = {
    discordRichPresence: false,
    mcpEnabled: false,
    mcpToken: '',
  };
  private shortcutSettings: ShortcutSettings = {
    doubleTapPlayPauseWindow: false,
  };
  private playbackSettings: PlaybackSettings = {
    taskbarProgress: false,
    audioOutputDevice: null,
    mobileStreamQuality: 'high',
  };

  private unsubLoginClosed: (() => void) | null = null;
  private unsubWebviewStateChanged: (() => void) | null = null;
  private webviewState: WebviewViewState = {
    activeProvider: null,
    defaultProvider: null,
    viewMode: 'custom',
    overlayOccluded: false,
    providers: [],
  };

  constructor(
    root: HTMLElement,
    onCustomViewChange?: (open: boolean) => void,
    onPreviewSceneState?: (snapshot: PlayerSnapshot) => void,
  ) {
    this.root = root;
    this.onCustomViewChange = onCustomViewChange;
    this.onPreviewSceneState = onPreviewSceneState;
    this.root.innerHTML = '';
    this.root.classList.add('ui-shell-root');

    // Header customizado da janela (sem decorações nativas do Windows)
    // Altura 50px para acomodar a WebView filha logo abaixo.
    this.headerBar = document.createElement('header');
    this.headerBar.className = 'ui-header-bar ui-interactive';
    this.headerBar.setAttribute('data-tauri-drag-region', '');

    const leftGroup = document.createElement('div');
    leftGroup.className = 'ui-header-left';
    leftGroup.setAttribute('data-tauri-drag-region', '');

    const brandEl = document.createElement('div');
    brandEl.className = 'ui-header-brand';
    brandEl.setAttribute('data-tauri-drag-region', '');
    const brandLogo = document.createElement('img');
    brandLogo.className = 'ui-header-logo';
    brandLogo.src = logoHeaderUrl;
    brandLogo.alt = APP_NAME;
    brandLogo.setAttribute('data-tauri-drag-region', '');
    brandEl.append(brandLogo);

    this.activeBadgeEl = document.createElement('button');
    this.activeBadgeEl.type = 'button';
    this.activeBadgeEl.className = 'ui-active-provider-badge';
    this.bindTranslation(() => {
      const label = t('switchProvider');
      setPopover(this.activeBadgeEl, label);
      this.activeBadgeEl.setAttribute('aria-label', label);
    });
    this.activeBadgeEl.style.display = 'none';
    this.activeBadgeEl.addEventListener('click', () => {
      void this.showProviderPicker();
    });

    leftGroup.append(brandEl, this.activeBadgeEl);

    const rightGroup = document.createElement('div');
    rightGroup.className = 'ui-header-actions';

    this.registerAppActions();
    this.headerActions = new HeaderActions(this.actions, {
      onMenuOpenChange: () => void this.syncWebviewOcclusion(),
    });
    this.bindTranslation(() => this.headerActions.render());

    this.settingsBtn = document.createElement('button');
    this.settingsBtn.type = 'button';
    this.settingsBtn.className = 'ui-win-btn ui-header-icon-btn';
    this.settingsBtn.innerHTML = SETTINGS_ICON;
    this.bindTranslation(() => {
      const label = t('settings');
      setPopover(this.settingsBtn, label);
      this.settingsBtn.setAttribute('aria-label', label);
    });
    this.settingsBtn.addEventListener('click', () => {
      void this.setSettingsOpen(!this.settingsOpen);
    });

    const windowControls = document.createElement('div');
    windowControls.className = 'ui-window-controls';

    const minBtn = document.createElement('button');
    minBtn.type = 'button';
    minBtn.className = 'ui-win-btn';
    this.bindTranslation(() => {
      const label = t('minimize');
      setPopover(minBtn, label);
      minBtn.setAttribute('aria-label', label);
    });
    minBtn.innerHTML = WIN_MIN_ICON;
    minBtn.addEventListener('click', () => {
      if (isTauriEnvironment()) void getCurrentWindow().minimize();
    });

    const maxBtn = document.createElement('button');
    maxBtn.type = 'button';
    maxBtn.className = 'ui-win-btn';
    this.bindTranslation(() => {
      setPopover(maxBtn, t('maximizeRestore'));
      maxBtn.setAttribute('aria-label', t('maximize'));
    });
    maxBtn.innerHTML = WIN_MAX_ICON;
    maxBtn.addEventListener('click', () => {
      if (isTauriEnvironment()) void getCurrentWindow().toggleMaximize();
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'ui-win-btn ui-win-btn--close';
    this.bindTranslation(() => {
      const label = t('close');
      setPopover(closeBtn, label);
      closeBtn.setAttribute('aria-label', label);
    });
    closeBtn.innerHTML = WIN_CLOSE_ICON;
    closeBtn.addEventListener('click', () => {
      if (isTauriEnvironment()) void getCurrentWindow().close();
    });

    windowControls.append(minBtn, maxBtn, closeBtn);
    // Timer para dormir: aparece só ligado; clicar cancela.
    this.sleepTimerBtn = document.createElement('button');
    this.sleepTimerBtn.type = 'button';
    this.sleepTimerBtn.className = 'ui-sleep-timer-badge';
    this.sleepTimerBtn.hidden = true;
    this.sleepTimerBtn.addEventListener('click', () => this.setSleepTimer(0));
    this.bindTranslation(() => this.syncSleepTimer());

    this.headerActions.attachPrimary(this.settingsBtn);
    rightGroup.append(this.sleepTimerBtn, this.headerActions.element, windowControls);
    this.headerBar.append(leftGroup, rightGroup);

    // Tela inicial / Seletor de provedores (mini cards)
    this.pickerContainer = document.createElement('main');
    this.pickerContainer.className = 'ui-picker-screen ui-interactive';

    const pickerShell = document.createElement('div');
    pickerShell.className = 'ui-picker-shell';

    const pickerHero = document.createElement('div');
    pickerHero.className = 'ui-picker-hero';

    const pickerTitle = document.createElement('h1');
    pickerTitle.className = 'ui-picker-title';
    this.bindTranslation(() => {
      pickerTitle.textContent = t('pickerTitle');
    });

    const pickerSubtitle = document.createElement('p');
    pickerSubtitle.className = 'ui-picker-subtitle';
    this.bindTranslation(() => {
      pickerSubtitle.textContent = t('pickerSubtitle');
    });

    const singleNotice = document.createElement('div');
    singleNotice.className = 'ui-single-provider-notice';
    const singleNoticeSpan = document.createElement('span');
    this.bindTranslation(() => {
      singleNoticeSpan.textContent = t('singleProviderNotice');
    });
    singleNotice.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>`;
    singleNotice.appendChild(singleNoticeSpan);

    const heroText = document.createElement('div');
    heroText.className = 'ui-picker-hero-text';
    heroText.append(pickerTitle, pickerSubtitle);

    pickerHero.append(heroText, singleNotice);

    this.cardsGridEl = document.createElement('div');
    this.cardsGridEl.className = 'ui-picker-sections';

    const pickerDisclaimer = document.createElement('p');
    pickerDisclaimer.className = 'ui-picker-disclaimer';
    this.bindTranslation(() => {
      pickerDisclaimer.textContent = t('pickerDisclaimer', { appName: APP_NAME });
    });

    pickerShell.append(pickerHero, this.cardsGridEl, pickerDisclaimer);
    this.pickerContainer.append(pickerShell);
    this.waveBg = new InteractiveWaveBackground(this.pickerContainer);

    // Modal de Configurações (estilo janela interna com seletor segmentado)
    this.settingsBackdrop = document.createElement('div');
    this.settingsBackdrop.className = 'ui-modal-backdrop ui-interactive';
    this.settingsBackdrop.addEventListener('click', (e) => {
      if (e.target === this.settingsBackdrop) {
        void this.setSettingsOpen(false);
      }
    });

    const settingsModal = document.createElement('div');
    settingsModal.className = 'ui-modal ui-settings-window';

    const modalHeader = document.createElement('div');
    modalHeader.className = 'ui-modal-header ui-settings-header';
    const modalTitle = document.createElement('div');
    modalTitle.className = 'ui-modal-title';
    this.bindTranslation(() => {
      modalTitle.textContent = t('settings');
    });

    const closeModalBtn = document.createElement('button');
    closeModalBtn.type = 'button';
    closeModalBtn.className = 'ui-win-btn ui-settings-close-btn';
    closeModalBtn.innerHTML = WIN_CLOSE_ICON;
    closeModalBtn.addEventListener('click', () => {
      void this.setSettingsOpen(false);
    });
    modalHeader.append(modalTitle, closeModalBtn);

    const settingsSplit = document.createElement('div');
    settingsSplit.className = 'ui-settings-split';

    // Barra lateral esquerda de categorias
    const sidebar = document.createElement('aside');
    sidebar.className = 'ui-settings-sidebar';
    for (const tab of SETTINGS_TABS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `ui-settings-nav-item ${tab.id === this.activeSettingsTab ? 'is-active' : ''}`;
      const labelSpan = document.createElement('span');
      this.bindTranslation(() => {
        labelSpan.textContent = t(tab.labelKey);
      });
      btn.innerHTML = `<span class="ui-segmented-icon">${tab.iconSvg}</span>`;
      btn.appendChild(labelSpan);
      btn.addEventListener('click', () => {
        this.setActiveSettingsTab(tab.id);
      });
      this.settingsTabButtons.set(tab.id, btn);
      sidebar.appendChild(btn);
    }

    this.settingsBodyEl = document.createElement('div');
    this.settingsBodyEl.className = 'ui-settings-window-body';
    settingsSplit.append(sidebar, this.settingsBodyEl);

    const createPanelHeader = (titleKey: TranslationKey, descKey: TranslationKey): HTMLDivElement => {
      const hdr = document.createElement('div');
      hdr.className = 'ui-settings-panel-header';
      const h = document.createElement('h2');
      h.className = 'ui-settings-panel-title';
      const p = document.createElement('p');
      p.className = 'ui-settings-panel-desc';
      this.bindTranslation(() => {
        h.textContent = t(titleKey);
        p.textContent = t(descKey);
      });
      hdr.append(h, p);
      return hdr;
    };

    /** Subtítulo + cartão de configurações, para dividir uma aba longa em partes. */
    const createSection = (
      titleKey: TranslationKey | null,
      ...rows: HTMLElement[]
    ): HTMLElement[] => {
      const card = document.createElement('div');
      card.className = 'ui-settings-group-card';
      card.append(...rows);
      if (!titleKey) return [card];
      const section = document.createElement('section');
      section.className = 'ui-settings-section';
      const title = document.createElement('h3');
      title.className = 'ui-settings-section-title';
      this.bindTranslation(() => {
        title.textContent = t(titleKey);
      });
      section.append(title, card);
      return [section];
    };

    // Aba: Geral
    const geralPanel = document.createElement('div');
    geralPanel.className = 'ui-settings-tab-panel';
    geralPanel.appendChild(createPanelHeader('geralTitle', 'geralDesc'));


    const hideToTrayRow = this.createSettingSwitchRow(
      'hideToTrayTitle',
      'hideToTrayDesc',
      (checked) => {
        void this.updateGeneralSetting('hideToTrayOnClose', checked);
      },
    );
    this.hideToTrayCheckbox = hideToTrayRow.checkbox;

    const notifyTrackRow = this.createSettingSwitchRow(
      'notifyTrackTitle',
      'notifyTrackDesc',
      (checked) => {
        void this.updateGeneralSetting('notifyOnTrackChange', checked);
      },
    );
    this.notifyTrackCheckbox = notifyTrackRow.checkbox;

    const launchStartupRow = this.createSettingSwitchRow(
      'launchStartupTitle',
      'launchStartupDesc',
      (checked) => {
        void this.updateGeneralSetting('launchAtStartup', checked);
      },
    );
    this.launchStartupCheckbox = launchStartupRow.checkbox;

    const preventSleepRow = this.createSettingSwitchRow(
      'preventSleepTitle',
      'preventSleepDesc',
      (checked) => {
        void this.updateGeneralSetting('preventSleep', checked);
      },
    );
    this.preventSleepCheckbox = preventSleepRow.checkbox;


    const providerField = this.createSettingSelectRow('defaultProviderLabel', 'defaultProviderHint');
    this.defaultProviderSelect = providerField.select;
    const noneOption = document.createElement('option');
    noneOption.value = '';
    this.bindTranslation(() => {
      noneOption.textContent = t('defaultProviderNone');
    });
    this.defaultProviderSelect.appendChild(noneOption);

    const options: Array<{ value: string; label: string }> = [
      { value: 'spotify', label: 'Spotify' },
      { value: 'youtube', label: 'YouTube' },
      { value: 'youtube-music', label: 'YouTube Music' },
      { value: 'apple-music', label: 'Apple Music' },
      { value: 'amazon-music', label: 'Amazon Music' },
      { value: 'tidal', label: 'Tidal' },
      { value: 'deezer', label: 'Deezer' },
      { value: 'qobuz', label: 'Qobuz' },
      { value: 'soundcloud', label: 'SoundCloud' },
    ];
    for (const opt of options) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      this.defaultProviderSelect.appendChild(o);
    }
    this.defaultProviderSelect.addEventListener('change', () => {
      const val = this.defaultProviderSelect.value;
      const next = val ? (val as ProviderId) : null;
      void this.updateDefaultProvider(next, true);
    });

    // Seletor de idioma
    const languageField = this.createSettingSelectRow('languageLabel');
    this.languageSelect = languageField.select;
    for (const loc of SUPPORTED_LOCALES) {
      const o = document.createElement('option');
      o.value = loc.code;
      o.textContent = loc.label;
      this.languageSelect.appendChild(o);
    }
    this.languageSelect.addEventListener('change', () => {
      const next = normalizeLocale(this.languageSelect.value);
      setLocale(next);
      void this.updateGeneralSetting('language', next);
    });
    geralPanel.append(
      ...createSection(null, languageField.row),
      ...createSection('sectionStartup', launchStartupRow.row, providerField.row),
      ...createSection('sectionWindow', hideToTrayRow.row, preventSleepRow.row),
      ...createSection('sectionNotifications', notifyTrackRow.row),
      ...createSection('sectionUpdates', this.createUpdatesRow()),
    );
    this.settingsTabPanels.set('geral', geralPanel);
    this.settingsBodyEl.appendChild(geralPanel);

    // Aba: Aparência (Zoom da página + ícone no cabeçalho)
    const aparenciaPanel = document.createElement('div');
    aparenciaPanel.className = 'ui-settings-tab-panel';
    aparenciaPanel.style.display = 'none';
    aparenciaPanel.appendChild(createPanelHeader('aparenciaTitle', 'aparenciaDesc'));


    const zoomCard = document.createElement('div');
    zoomCard.className = 'ui-setting-switch-container ui-zoom-card';

    const zoomHeader = document.createElement('div');
    zoomHeader.className = 'ui-setting-switch-left';
    const zoomTitleWrap = document.createElement('div');
    zoomTitleWrap.className = 'ui-setting-switch-text';
    const zoomTitle = document.createElement('div');
    zoomTitle.className = 'ui-setting-label';
    const zoomDesc = document.createElement('div');
    zoomDesc.className = 'ui-setting-hint';
    this.bindTranslation(() => {
      zoomTitle.textContent = t('pageZoomTitle');
      zoomDesc.textContent = t('pageZoomDesc');
    });
    zoomTitleWrap.append(zoomTitle, zoomDesc);

    zoomHeader.append(zoomTitleWrap);

    const zoomControlRow = document.createElement('div');
    zoomControlRow.className = 'ui-zoom-controls';
    this.pageZoomSlider = document.createElement('input');
    this.pageZoomSlider.type = 'range';
    this.pageZoomSlider.className = 'ui-range ui-zoom-slider';
    this.pageZoomSlider.min = '50';
    this.pageZoomSlider.max = '200';
    this.pageZoomSlider.step = '5';
    this.pageZoomSlider.value = '100';
    this.pageZoomSlider.addEventListener('input', () => {
      const pct = Number(this.pageZoomSlider.value);
      this.pageZoomValueEl.textContent = `${pct}%`;
      void this.updatePageZoom(pct / 100);
    });

    this.pageZoomValueEl = document.createElement('button');
    this.pageZoomValueEl.type = 'button';
    this.pageZoomValueEl.className = 'ui-zoom-value';
    this.pageZoomValueEl.textContent = '100%';
    this.bindTranslation(() => {
      setPopover(this.pageZoomValueEl, t('pageZoomResetTitle'));
    });
    this.pageZoomValueEl.addEventListener('click', () => {
      this.pageZoomSlider.value = '100';
      this.pageZoomValueEl.textContent = '100%';
      void this.updatePageZoom(1.0);
    });

    zoomControlRow.append(this.pageZoomSlider, this.pageZoomValueEl);
    zoomCard.append(zoomHeader, zoomControlRow);

    const iconOnlyRow = this.createSettingSwitchRow(
      'iconOnlyTitle',
      'iconOnlyDesc',
      (checked) => {
        void this.updateAppearanceSetting('headerProviderIconOnly', checked);
      },
    );
    this.headerProviderIconOnlyCheckbox = iconOnlyRow.checkbox;

    const taskbarProgressRow = this.createSettingSwitchRow(
      'taskbarProgressTitle',
      'taskbarProgressDesc',
      (checked) => {
        void this.updatePlaybackSetting('taskbarProgress', checked);
      },
    );
    this.taskbarProgressCheckbox = taskbarProgressRow.checkbox;

    const aparenciaGroup = document.createElement('div');
    aparenciaGroup.className = 'ui-settings-group-card';
    aparenciaGroup.append(zoomCard, iconOnlyRow.row, taskbarProgressRow.row);

    aparenciaPanel.append(aparenciaGroup);
    this.settingsTabPanels.set('aparencia', aparenciaPanel);
    this.settingsBodyEl.appendChild(aparenciaPanel);

    // Aba: Integração (Discord Rich Presence e MCP)
    const integracaoPanel = document.createElement('div');
    integracaoPanel.className = 'ui-settings-tab-panel';
    integracaoPanel.style.display = 'none';
    integracaoPanel.appendChild(createPanelHeader('integracaoTitle', 'integracaoDesc'));


    const discordRow = this.createSettingSwitchRow(
      'discordTitle',
      'discordDesc',
      (checked) => {
        void this.updateIntegrationSetting('discordRichPresence', checked);
      },
    );
    this.discordRpcCheckbox = discordRow.checkbox;

    const mcpRow = this.createSettingSwitchRow(
      'mcpTitle',
      'mcpDesc',
      (checked) => {
        void this.updateIntegrationSetting('mcpEnabled', checked);
      },
    );
    this.mcpCheckbox = mcpRow.checkbox;

    const integracaoGroup = document.createElement('div');
    integracaoGroup.className = 'ui-settings-group-card';
    // Integrações: o Onda fala com serviços de fora. O MCP é o contrário (o assistente se
    // conecta ao Onda), então fica em Conexões.
    integracaoGroup.append(discordRow.row);

    // Endereço/token do MCP (visível somente com o MCP habilitado)
    this.mcpCardEl = document.createElement('div');
    this.mcpCardEl.className = 'ui-mcp-card';
    this.mcpCardEl.style.display = 'none';

    const mcpUrlLabel = document.createElement('div');
    mcpUrlLabel.className = 'ui-mcp-label';
    this.mcpUrlEl = document.createElement('div');
    this.mcpUrlEl.className = 'ui-pairing-token-code';
    const mcpTokenLabel = document.createElement('div');
    mcpTokenLabel.className = 'ui-mcp-label';
    const mcpCommandLabel = document.createElement('div');
    mcpCommandLabel.className = 'ui-mcp-label';
    this.mcpCommandEl = document.createElement('div');
    this.mcpCommandEl.className = 'ui-pairing-token-code';

    const mcpTokenRow = document.createElement('div');
    mcpTokenRow.className = 'ui-pairing-token-row';
    this.mcpTokenEl = document.createElement('span');
    this.mcpTokenEl.className = 'ui-pairing-token-code';

    const mcpCopyTokenBtn = this.createIconButton(COPY_ICON, 'copyToken');
    // Um botão por forma de conexão; cada um copia o JSON que o assistente espera.
    const makeConfigButton = (labelKey: TranslationKey, build: (info: McpInfo) => string) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ui-mini-btn';
      this.bindTranslation(() => {
        btn.textContent = t(labelKey);
      });
      btn.addEventListener('click', () => {
        if (!this.mcpInfo?.token) return;
        void navigator.clipboard?.writeText(build(this.mcpInfo));
        btn.textContent = t('copiedToken');
        window.setTimeout(() => {
          btn.textContent = t(labelKey);
        }, 1500);
      });
      return btn;
    };
    const mcpConfigButtons = document.createElement('div');
    mcpConfigButtons.className = 'ui-mcp-config-buttons';
    mcpConfigButtons.append(
      makeConfigButton('mcpCopyConfig', (info) => this.buildMcpConfigJson(info)),
      makeConfigButton('mcpCopyConfigStdio', (info) => buildMcpStdioConfigJson(info)),
    );
    const mcpRotateBtn = this.createIconButton(REFRESH_ICON, 'mcpNewTokenTitle');

    const mcpHint = document.createElement('div');
    mcpHint.className = 'ui-setting-hint';

    this.bindTranslation(() => {
      mcpUrlLabel.textContent = t('mcpUrlLabel');
      mcpTokenLabel.textContent = t('mcpTokenLabel');
      mcpCommandLabel.textContent = t('mcpCommandLabel');
      mcpHint.textContent = t('mcpSecurityHint');
    });

    mcpCopyTokenBtn.addEventListener('click', () => {
      if (!this.mcpInfo?.token) return;
      void navigator.clipboard?.writeText(this.mcpInfo.token);
      this.flashCopiedIcon(mcpCopyTokenBtn, 'copyToken');
    });
    mcpRotateBtn.addEventListener('click', () => {
      void bridge
        .rotateMcpToken()
        .then((info) => {
          this.mcpInfo = info;
          this.renderMcpCard();
        })
        .catch((err) => console.error('Failed to rotate MCP token', err));
    });

    mcpTokenRow.append(this.mcpTokenEl, mcpCopyTokenBtn, mcpRotateBtn);
    const mcpUrlLine = document.createElement('div');
    mcpUrlLine.className = 'ui-mcp-line';
    const mcpCopyUrlBtn = this.createIconButton(COPY_ICON, 'copyAddress');
    mcpCopyUrlBtn.addEventListener('click', () => {
      if (!this.mcpInfo?.url) return;
      void navigator.clipboard?.writeText(this.mcpInfo.url);
      this.flashCopiedIcon(mcpCopyUrlBtn, 'copyAddress');
    });
    const mcpUrlRow = document.createElement('div');
    mcpUrlRow.className = 'ui-pairing-token-row';
    mcpUrlRow.append(this.mcpUrlEl, mcpCopyUrlBtn);
    mcpUrlLine.append(mcpUrlLabel, mcpUrlRow);
    const mcpTokenLine = document.createElement('div');
    mcpTokenLine.className = 'ui-mcp-line';
    mcpTokenLine.append(mcpTokenLabel, mcpTokenRow);
    // Para assistentes que abrem o servidor como programa (stdio): não precisa de token.
    const mcpCommandLine = document.createElement('div');
    mcpCommandLine.className = 'ui-mcp-line';
    const mcpCopyCommandBtn = this.createIconButton(COPY_ICON, 'copyCommand');
    mcpCopyCommandBtn.addEventListener('click', () => {
      if (!this.mcpInfo?.command) return;
      void navigator.clipboard?.writeText(mcpStdioCommand(this.mcpInfo.command));
      this.flashCopiedIcon(mcpCopyCommandBtn, 'copyCommand');
    });
    const mcpCommandRow = document.createElement('div');
    mcpCommandRow.className = 'ui-pairing-token-row';
    mcpCommandRow.append(this.mcpCommandEl, mcpCopyCommandBtn);
    mcpCommandLine.append(mcpCommandLabel, mcpCommandRow);
    this.mcpCardEl.append(mcpUrlLine, mcpTokenLine, mcpCommandLine, mcpHint, mcpConfigButtons);
    // Dentro do item do MCP, para ficar claro que estas opções são dele.
    mcpRow.row.appendChild(this.mcpCardEl);

    integracaoPanel.append(integracaoGroup);
    this.settingsTabPanels.set('integracao', integracaoPanel);
    this.settingsBodyEl.appendChild(integracaoPanel);

    // Aba: Dispositivos e apps (celular: QR/token, pedidos e qualidade; conectados)
    const companionPanel = document.createElement('div');
    companionPanel.className = 'ui-settings-tab-panel';
    companionPanel.style.display = 'none';
    companionPanel.appendChild(createPanelHeader('companionTitle', 'companionDesc'));

    const pairingCard = document.createElement('div');
    pairingCard.className = 'ui-pairing-card';
    this.pairingQrEl = document.createElement('div');
    this.pairingQrEl.className = 'ui-pairing-qr';
    this.pairingQrEl.innerHTML = '<span style="font-size:11px;color:#555">QR...</span>';

    // O QR é o caminho principal; endereço e token ficam em "Conectar manualmente".
    const pairingInfoWrap = document.createElement('div');
    pairingInfoWrap.className = 'ui-pairing-info';
    const connectTitle = document.createElement('div');
    connectTitle.className = 'ui-setting-label';
    const steps = document.createElement('ol');
    steps.className = 'ui-pairing-steps';
    const step1 = document.createElement('li');
    const step2 = document.createElement('li');
    steps.append(step1, step2);
    const wifiHint = document.createElement('div');
    wifiHint.className = 'ui-setting-hint';
    this.bindTranslation(() => {
      connectTitle.textContent = t('phoneConnectTitle');
      step1.textContent = t('phoneStep1');
      step2.textContent = t('phoneStep2');
      wifiHint.textContent = t('phoneSameWifi');
    });
    pairingInfoWrap.append(connectTitle, steps, wifiHint);
    pairingCard.append(this.pairingQrEl, pairingInfoWrap);

    this.pairingTitleEl = document.createElement('div');
    this.pairingTitleEl.className = 'ui-pairing-manual-value';
    this.bindTranslation(() => {
      if (!this.currentPairingDeviceName) {
        this.pairingTitleEl.textContent = t('pairingTitle');
      }
    });

    this.pairingUrlEl = document.createElement('div');
    this.pairingUrlEl.className = 'ui-pairing-token-code';
    this.bindTranslation(() => {
      if (!this.hasPairingUrl) {
        this.pairingUrlEl.textContent = t('pairingUrlLoading');
      }
    });
    const urlCopyBtn = this.createIconButton(COPY_ICON, 'copyAddress');
    urlCopyBtn.addEventListener('click', () => {
      const url = this.pairingUrlEl.textContent ?? '';
      if (!this.hasPairingUrl || !url) return;
      void navigator.clipboard?.writeText(url);
      this.flashCopiedIcon(urlCopyBtn, 'copyAddress');
    });
    const urlRow = document.createElement('div');
    urlRow.className = 'ui-pairing-token-row';
    urlRow.append(this.pairingUrlEl, urlCopyBtn);

    const tokenRow = document.createElement('div');
    tokenRow.className = 'ui-pairing-token-row';
    this.pairingTokenEl = document.createElement('span');
    this.pairingTokenEl.className = 'ui-pairing-token-code';
    this.pairingTokenEl.textContent = '...';

    const pairingCopyBtn = this.createIconButton(COPY_ICON, 'copyToken');
    pairingCopyBtn.addEventListener('click', () => {
      if (!this.currentPairingToken) return;
      void navigator.clipboard?.writeText(this.currentPairingToken);
      this.flashCopiedIcon(pairingCopyBtn, 'copyToken');
    });
    const rotateTokenBtn = this.createIconButton(REFRESH_ICON, 'newTokenTitle');
    // Trocar o token derruba quem conecta com ele: pede um segundo clique.
    this.armConfirm(rotateTokenBtn, () => t('rotateTokenConfirm'), () => t('newTokenTitle'), () => {
      void bridge.rotatePairingToken().then((pairing) => {
        this.currentPairingToken = pairing.token;
        this.hasPairingUrl = true;
        if (pairing.deviceName) {
          this.currentPairingDeviceName = pairing.deviceName;
          this.pairingTitleEl.textContent = pairing.deviceName;
        }
        this.pairingQrEl.innerHTML = pairing.qrSvg;
        this.pairingUrlEl.textContent = pairing.httpBaseUrl;
        this.pairingTokenEl.textContent = pairing.token;
        void this.loadIntegrationData();
      });
    });
    tokenRow.append(this.pairingTokenEl, pairingCopyBtn, rotateTokenBtn);

    const manual = document.createElement('details');
    manual.className = 'ui-pairing-manual';
    const manualSummary = document.createElement('summary');
    const manualBody = document.createElement('div');
    manualBody.className = 'ui-pairing-manual-body';
    const manualLine = (labelKey: TranslationKey, value: HTMLElement): HTMLElement => {
      const line = document.createElement('div');
      line.className = 'ui-mcp-line';
      const label = document.createElement('div');
      label.className = 'ui-mcp-label';
      this.bindTranslation(() => {
        label.textContent = t(labelKey);
      });
      line.append(label, value);
      return line;
    };
    this.bindTranslation(() => {
      manualSummary.textContent = t('pairingManual');
    });
    manualBody.append(
      manualLine('pairingComputer', this.pairingTitleEl),
      manualLine('pairingAddress', urlRow),
      manualLine('pairingTokenLabel', tokenRow),
    );
    manual.append(manualSummary, manualBody);

    this.pendingPairingSectionEl = document.createElement('div');
    this.pendingPairingSectionEl.className = 'ui-pending-section';
    this.pendingPairingSectionEl.style.display = 'none';
    const pendingTitle = document.createElement('div');
    pendingTitle.className = 'ui-setting-label';
    this.bindTranslation(() => {
      pendingTitle.textContent = t('pendingPairingTitle');
    });
    this.pendingPairingListEl = document.createElement('div');
    this.pendingPairingListEl.className = 'ui-devices-list';
    this.pendingPairingSectionEl.append(pendingTitle, this.pendingPairingListEl);

    const devicesHeader = document.createElement('div');
    devicesHeader.className = 'ui-devices-header';
    const devicesLeft = document.createElement('div');
    devicesLeft.className = 'ui-setting-switch-left';
    const devicesTitleWrap = document.createElement('div');
    devicesTitleWrap.className = 'ui-setting-switch-text';
    const devicesTitle = document.createElement('div');
    devicesTitle.className = 'ui-setting-label';
    const devicesDesc = document.createElement('div');
    devicesDesc.className = 'ui-setting-hint';
    // Link para a documentação da API (o endereço fica no Rust: DEVELOPER_DOCS_URL).
    const docsLink = document.createElement('button');
    docsLink.type = 'button';
    docsLink.className = 'ui-inline-link';
    docsLink.addEventListener('click', () => {
      void bridge.openDeveloperDocs().catch((err) => console.error('Failed to open docs', err));
    });
    const devicesDocs = document.createElement('div');
    devicesDocs.className = 'ui-setting-hint';
    this.bindTranslation(() => {
      devicesTitle.textContent = t('devicesTitle');
      devicesDesc.textContent = t('thirdPartyAppsHint');
      const [before, after = ''] = t('developerDocs').split('{link}');
      docsLink.textContent = t('developerDocsLink');
      devicesDocs.replaceChildren(before, docsLink, after);
    });
    devicesTitleWrap.append(devicesTitle, devicesDesc, devicesDocs);
    devicesLeft.append(devicesTitleWrap);

    // A lista se atualiza sozinha enquanto a aba está aberta.
    devicesHeader.append(devicesLeft);

    this.devicesListEl = document.createElement('div');
    this.devicesListEl.className = 'ui-devices-list';
    // Dispositivos e apps: quem se conecta ao Onda pela rede local. Celular (QR, pedidos e
    // qualidade) numa aba; a lista do que já está conectado (celular ou app de terceiros) na outra.
    const phonePane = document.createElement('div');
    phonePane.className = 'ui-settings-subpane';
    phonePane.append(pairingCard, manual);
    const connectedPane = document.createElement('div');
    connectedPane.className = 'ui-settings-subpane';
    connectedPane.append(devicesHeader, this.devicesListEl);
    this.devicesSubtabs = this.createSubtabs([
      { labelKey: 'sectionPhone', pane: phonePane },
      { labelKey: 'sectionConnected', pane: connectedPane },
    ]);
    // Pedidos de acesso (do celular ou de um app) ficam acima das abas: precisam de resposta.
    companionPanel.append(this.pendingPairingSectionEl, this.devicesSubtabs.bar, phonePane, connectedPane);

    // Aba: Assistentes de IA (servidor MCP)
    const assistentesPanel = document.createElement('div');
    assistentesPanel.className = 'ui-settings-tab-panel';
    assistentesPanel.style.display = 'none';
    assistentesPanel.append(
      createPanelHeader('assistentesTitle', 'assistentesDesc'),
      ...createSection(null, mcpRow.row),
    );
    this.settingsTabPanels.set('assistentes', assistentesPanel);
    this.settingsBodyEl.appendChild(assistentesPanel);
    this.settingsTabPanels.set('companion', companionPanel);
    this.settingsBodyEl.appendChild(companionPanel);

    // Aba: Reprodução
    const reproducaoPanel = document.createElement('div');
    reproducaoPanel.className = 'ui-settings-tab-panel';
    reproducaoPanel.style.display = 'none';
    reproducaoPanel.appendChild(createPanelHeader('reproducaoTitle', 'reproducaoDesc'));

    const audioOutputField = this.createSettingSelectRow(
      'audioOutputTitle',
      // Só no Windows a página do provedor consegue trocar de saída.
      navigator.userAgent.includes('Windows') ? 'audioOutputDesc' : 'audioOutputDescCapture',
    );
    this.audioOutputSelect = audioOutputField.select;
    this.audioCaptureNotice = document.createElement('p');
    this.audioCaptureNotice.className = 'ui-audio-capture-notice';
    this.audioCaptureNotice.setAttribute('role', 'status');
    audioOutputField.row.appendChild(this.audioCaptureNotice);
    this.bindTranslation(() => this.renderAudioCaptureNotice());
    this.bindTranslation(() => {
      this.syncAudioOutputSelect();
    });
    this.audioOutputSelect.addEventListener('change', () => {
      const value = this.audioOutputSelect.value.trim();
      void this.updatePlaybackSetting('audioOutputDevice', value ? value : null);
    });

    const mobileQualityField = this.createSettingSelectRow('mobileQualityTitle', 'mobileQualityDesc');
    this.mobileQualitySelect = mobileQualityField.select;
    const qualityOptions: Array<{ value: string; key: TranslationKey }> = [
      { value: 'high', key: 'mobileQualityHigh' },
      { value: 'balanced', key: 'mobileQualityBalanced' },
      { value: 'economy', key: 'mobileQualityEconomy' },
    ];
    for (const item of qualityOptions) {
      const opt = document.createElement('option');
      opt.value = item.value;
      this.bindTranslation(() => {
        opt.textContent = t(item.key);
      });
      this.mobileQualitySelect.appendChild(opt);
    }
    this.mobileQualitySelect.addEventListener('change', () => {
      void this.updatePlaybackSetting('mobileStreamQuality', this.mobileQualitySelect.value);
    });

    // O timer vive no app (vale também para o celular e o MCP); aqui só se liga ou desliga.
    const sleepTimerField = this.createSettingSelectRow('sleepTimerTitle', 'sleepTimerDesc');
    this.sleepTimerSelect = sleepTimerField.select;
    this.sleepTimerSelect.addEventListener('change', () => {
      const value = this.sleepTimerSelect?.value ?? '';
      if (value === 'active') return;
      this.setSleepTimer(Number(value));
    });
    this.bindTranslation(() => this.syncSleepTimer());

    const reproducaoGroup = document.createElement('div');
    reproducaoGroup.className = 'ui-settings-group-card';
    reproducaoGroup.append(audioOutputField.row, sleepTimerField.row);
    // A qualidade do áudio enviado ao celular fica junto do pareamento.
    phonePane.append(...createSection(null, mobileQualityField.row));
    reproducaoPanel.append(reproducaoGroup);
    this.settingsTabPanels.set('reproducao', reproducaoPanel);
    this.settingsBodyEl.appendChild(reproducaoPanel);

    // Aba: Atalhos
    const atalhosPanel = document.createElement('div');
    atalhosPanel.className = 'ui-settings-tab-panel';
    atalhosPanel.style.display = 'none';
    atalhosPanel.appendChild(createPanelHeader('atalhosTitle', 'atalhosDesc'));

    const doubleTapRow = this.createSettingSwitchRow(
      'doubleTapTitle',
      'doubleTapDesc',
      (checked) => {
        void this.updateShortcutSetting('doubleTapPlayPauseWindow', checked);
      },
    );
    this.doubleTapPlayPauseCheckbox = doubleTapRow.checkbox;

    const atalhosGroup = document.createElement('div');
    atalhosGroup.className = 'ui-settings-group-card';

    const paletteRow = document.createElement('div');
    paletteRow.className = 'ui-setting-switch-row';
    const paletteLeft = document.createElement('div');
    paletteLeft.className = 'ui-setting-switch-left';
    const paletteText = document.createElement('div');
    paletteText.className = 'ui-setting-switch-text';
    const paletteTitle = document.createElement('div');
    paletteTitle.className = 'ui-setting-label';
    const paletteDesc = document.createElement('div');
    paletteDesc.className = 'ui-setting-hint';
    this.bindTranslation(() => {
      paletteTitle.textContent = t('paletteShortcutTitle');
      paletteDesc.textContent = t('paletteShortcutDesc');
    });
    paletteText.append(paletteTitle, paletteDesc);
    paletteLeft.append(paletteText);
    const paletteKey = document.createElement('kbd');
    paletteKey.className = 'ui-kbd';
    paletteKey.textContent = paletteShortcutLabel();
    paletteRow.append(paletteLeft, paletteKey);
    const paletteContainer = document.createElement('div');
    paletteContainer.className = 'ui-setting-switch-container';
    paletteContainer.appendChild(paletteRow);

    atalhosGroup.append(paletteContainer, doubleTapRow.row);

    const hotkeysHint = document.createElement('p');
    hotkeysHint.className = 'ui-settings-section-hint';
    this.bindTranslation(() => {
      hotkeysHint.textContent = t('hotkeysHint');
      this.hotkeySettings.render();
    });
    const [hotkeysSection] = createSection('sectionGlobalHotkeys', this.hotkeySettings.element);
    hotkeysSection.querySelector('.ui-settings-section-title')?.after(hotkeysHint);
    atalhosPanel.append(atalhosGroup, hotkeysSection);
    this.settingsTabPanels.set('atalhos', atalhosPanel);
    this.settingsBodyEl.appendChild(atalhosPanel);

    // Aba: Plugins
    const pluginsPanel = document.createElement('div');
    pluginsPanel.className = 'ui-settings-tab-panel';
    pluginsPanel.style.display = 'none';
    pluginsPanel.appendChild(createPanelHeader('pluginsTitle', 'pluginsDesc'));

    const pluginsActions = document.createElement('div');
    pluginsActions.className = 'ui-plugins-actions';

    const folderInput = document.createElement('input');
    folderInput.type = 'file';
    folderInput.multiple = true;
    folderInput.setAttribute('webkitdirectory', '');
    folderInput.style.display = 'none';

    const installFolderBtn = document.createElement('button');
    installFolderBtn.type = 'button';
    installFolderBtn.className = 'ui-setting-action-btn';
    installFolderBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`;
    const installFolderLabel = document.createElement('span');
    installFolderBtn.appendChild(installFolderLabel);
    this.bindTranslation(() => {
      installFolderLabel.textContent = t('installFromFolder');
    });
    installFolderBtn.addEventListener('click', () => {
      folderInput.value = '';
      folderInput.click();
    });

    folderInput.addEventListener('change', () => {
      const files = folderInput.files;
      if (!files || files.length === 0) return;
      void this.installPluginFromFolder(files);
    });

    const installTestBtn = document.createElement('button');
    installTestBtn.type = 'button';
    installTestBtn.className = 'ui-setting-action-btn is-primary';
    const installTestLabel = document.createElement('span');
    installTestBtn.appendChild(installTestLabel);
    this.bindTranslation(() => {
      installTestLabel.textContent = t('installTestPlugin');
    });
    installTestBtn.addEventListener('click', () => {
      void this.installSampleTestPlugin();
    });

    pluginsActions.append(folderInput, installFolderBtn, installTestBtn);

    this.pluginsListEl = document.createElement('div');
    this.pluginsListEl.className = 'ui-plugins-list';

    pluginsPanel.append(pluginsActions, this.pluginsListEl);
    this.settingsTabPanels.set('plugins', pluginsPanel);
    this.settingsBodyEl.appendChild(pluginsPanel);

    // Visão dedicada de Estatísticas / Dashboard (tela cheia da área do webview)
    this.dashboardViewEl = document.createElement('section');
    this.dashboardViewEl.className = 'ui-dashboard-view ui-interactive';

    const dashboardShell = document.createElement('div');
    dashboardShell.className = 'ui-dashboard-shell';

    const dashboardTopHeader = document.createElement('div');
    dashboardTopHeader.className = 'ui-dashboard-header';

    const dashboardTitleWrap = document.createElement('div');
    dashboardTitleWrap.className = 'ui-dashboard-title-wrap';
    const dashboardTitleEl = document.createElement('h2');
    dashboardTitleEl.className = 'ui-dashboard-title';
    const dashboardDescEl = document.createElement('p');
    dashboardDescEl.className = 'ui-dashboard-desc';
    this.bindTranslation(() => {
      dashboardTitleEl.textContent = t('dashboardTitle');
      dashboardDescEl.textContent = t('dashboardDesc');
    });
    dashboardTitleWrap.append(dashboardTitleEl);
    this.dashboardViewEl.addEventListener(
      'scroll',
      () => {
        dashboardTopHeader.classList.toggle('is-stuck', this.dashboardViewEl.scrollTop > 12);
      },
      { passive: true },
    );

    const dashboardHeaderActions = document.createElement('div');
    dashboardHeaderActions.className = 'ui-dashboard-header-actions';

    this.dashboardSourcePillEl = document.createElement('button');
    this.dashboardSourcePillEl.type = 'button';
    this.dashboardSourcePillEl.className = 'ui-dashboard-source-pill';
    this.dashboardSourcePillEl.style.display = 'none';
    this.dashboardSourcePillEl.addEventListener('click', () => {
      void this.setDashboardProviderFilter(null);
    });

    const dashboardFilterBar = document.createElement('div');
    dashboardFilterBar.className = 'ui-dashboard-filters';
    const filterDefs: Array<{ days: number | null; key: TranslationKey }> = [
      { days: 0, key: 'dashboardFilterToday' },
      { days: 7, key: 'dashboardFilter7d' },
      { days: 30, key: 'dashboardFilter30d' },
      { days: null, key: 'dashboardFilterAll' },
    ];
    for (const def of filterDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `ui-dashboard-filter-btn ${def.days === this.dashboardPeriodDays ? 'is-active' : ''}`;
      this.bindTranslation(() => {
        btn.textContent = t(def.key);
      });
      btn.addEventListener('click', () => {
        this.dashboardPeriodDays = def.days;
        for (const [d, b] of this.dashboardFilterButtons.entries()) {
          b.classList.toggle('is-active', d === def.days);
        }
        void this.loadTelemetryDashboard();
      });
      this.dashboardFilterButtons.set(def.days, btn);
      dashboardFilterBar.appendChild(btn);
    }

    this.dashboardMenuWrap = document.createElement('div');
    this.dashboardMenuWrap.className = 'ui-dashboard-menu-wrap';

    const dashboardMenuBtn = document.createElement('button');
    dashboardMenuBtn.type = 'button';
    dashboardMenuBtn.className = 'ui-dashboard-icon-btn';
    dashboardMenuBtn.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg>`;
    this.bindTranslation(() => {
      const label = t('dashboardMoreActions');
      setPopover(dashboardMenuBtn, label);
      dashboardMenuBtn.setAttribute('aria-label', label);
    });
    dashboardMenuBtn.addEventListener('click', () => {
      this.setDashboardMenuOpen(!this.dashboardMenuOpen);
    });

    this.dashboardMenuEl = document.createElement('div');
    this.dashboardMenuEl.className = 'ui-dashboard-menu';
    this.dashboardMenuEl.setAttribute('role', 'menu');

    const menuRefreshBtn = document.createElement('button');
    menuRefreshBtn.type = 'button';
    menuRefreshBtn.className = 'ui-dashboard-menu-item';
    menuRefreshBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>`;
    const menuRefreshLabel = document.createElement('span');
    menuRefreshBtn.appendChild(menuRefreshLabel);
    this.bindTranslation(() => {
      menuRefreshLabel.textContent = t('refresh');
    });
    menuRefreshBtn.addEventListener('click', () => {
      this.setDashboardMenuOpen(false);
      void this.loadTelemetryDashboard();
    });

    const menuExportJsonBtn = document.createElement('button');
    menuExportJsonBtn.type = 'button';
    menuExportJsonBtn.className = 'ui-dashboard-menu-item';
    menuExportJsonBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;
    const menuExportJsonLabel = document.createElement('span');
    menuExportJsonBtn.appendChild(menuExportJsonLabel);
    this.bindTranslation(() => {
      menuExportJsonLabel.textContent = t('dashboardExportJson');
    });
    menuExportJsonBtn.addEventListener('click', () => {
      this.setDashboardMenuOpen(false);
      void this.handleExportTelemetry('json');
    });

    const menuExportCsvBtn = document.createElement('button');
    menuExportCsvBtn.type = 'button';
    menuExportCsvBtn.className = 'ui-dashboard-menu-item';
    menuExportCsvBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>`;
    const menuExportCsvLabel = document.createElement('span');
    menuExportCsvBtn.appendChild(menuExportCsvLabel);
    this.bindTranslation(() => {
      menuExportCsvLabel.textContent = t('dashboardExportCsv');
    });
    menuExportCsvBtn.addEventListener('click', () => {
      this.setDashboardMenuOpen(false);
      void this.handleExportTelemetry('csv');
    });

    const menuClearBtn = document.createElement('button');
    menuClearBtn.type = 'button';
    menuClearBtn.className = 'ui-dashboard-menu-item is-danger';
    menuClearBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`;
    const menuClearLabel = document.createElement('span');
    menuClearBtn.appendChild(menuClearLabel);
    this.bindTranslation(() => {
      menuClearLabel.textContent = t('dashboardClearData');
    });
    menuClearBtn.addEventListener('click', () => {
      this.setDashboardMenuOpen(false);
      this.setDashboardConfirmOpen(true);
    });

    this.dashboardMenuEl.append(menuRefreshBtn, menuExportJsonBtn, menuExportCsvBtn, menuClearBtn);
    this.dashboardMenuWrap.append(dashboardMenuBtn, this.dashboardMenuEl);

    dashboardHeaderActions.append(this.dashboardSourcePillEl, dashboardFilterBar, this.dashboardMenuWrap);
    dashboardTopHeader.append(dashboardTitleWrap, dashboardHeaderActions);

    this.dashboardBodyEl = document.createElement('div');
    this.dashboardBodyEl.className = 'ui-dashboard-body';

    this.dashboardConfirmBackdrop = document.createElement('div');
    this.dashboardConfirmBackdrop.className = 'ui-dashboard-confirm-backdrop';
    this.dashboardConfirmBackdrop.setAttribute('role', 'dialog');
    this.dashboardConfirmBackdrop.setAttribute('aria-modal', 'true');
    this.dashboardConfirmBackdrop.addEventListener('click', (e) => {
      if (e.target === this.dashboardConfirmBackdrop) {
        this.setDashboardConfirmOpen(false);
      }
    });

    const confirmModal = document.createElement('div');
    confirmModal.className = 'ui-dashboard-confirm-modal';

    const confirmIcon = document.createElement('div');
    confirmIcon.className = 'ui-dashboard-confirm-icon';
    confirmIcon.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>`;

    const confirmTitle = document.createElement('h3');
    confirmTitle.className = 'ui-dashboard-confirm-title';

    const confirmDesc = document.createElement('p');
    confirmDesc.className = 'ui-dashboard-confirm-desc';

    const confirmActions = document.createElement('div');
    confirmActions.className = 'ui-dashboard-confirm-actions';

    const confirmCancelBtn = document.createElement('button');
    confirmCancelBtn.type = 'button';
    confirmCancelBtn.className = 'ui-dashboard-confirm-btn';
    confirmCancelBtn.addEventListener('click', () => {
      this.setDashboardConfirmOpen(false);
    });

    const confirmOkBtn = document.createElement('button');
    confirmOkBtn.type = 'button';
    confirmOkBtn.className = 'ui-dashboard-confirm-btn is-danger';
    confirmOkBtn.addEventListener('click', () => {
      confirmOkBtn.disabled = true;
      void (async () => {
        try {
          await bridge.clearTelemetryDashboard();
          this.setDashboardConfirmOpen(false);
          await this.loadTelemetryDashboard();
        } catch (err) {
          console.error('Failed to clear telemetry dashboard', err);
        } finally {
          confirmOkBtn.disabled = false;
        }
      })();
    });

    this.bindTranslation(() => {
      confirmTitle.textContent = t('dashboardClearConfirmTitle');
      confirmDesc.textContent = t('dashboardClearConfirmDesc');
      confirmCancelBtn.textContent = t('dashboardClearConfirmCancel');
      confirmOkBtn.textContent = t('dashboardClearConfirmOk');
      if (this.dashboardData) {
        this.renderTelemetryDashboard();
      }
    });

    confirmActions.append(confirmCancelBtn, confirmOkBtn);
    confirmModal.append(confirmIcon, confirmTitle, confirmDesc, confirmActions);
    this.dashboardConfirmBackdrop.appendChild(confirmModal);

    dashboardShell.append(dashboardTopHeader, dashboardDescEl, this.dashboardBodyEl);
    this.dashboardViewEl.append(dashboardShell, this.dashboardConfirmBackdrop);

    const modalFooter = document.createElement('div');
    modalFooter.className = 'ui-settings-footer';
    const savedNotice = document.createElement('div');
    savedNotice.className = 'ui-settings-saved-notice';
    const savedNoticeSpan = document.createElement('span');
    this.bindTranslation(() => {
      savedNoticeSpan.textContent = t('autoSaved');
    });
    savedNotice.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/></svg>`;
    savedNotice.appendChild(savedNoticeSpan);
    const versionEl = document.createElement('span');
    versionEl.className = 'ui-settings-version';
    void updater.appVersion().then((version) => {
      if (version) versionEl.textContent = `v${version}`;
    });
    modalFooter.append(savedNotice, versionEl);

    settingsModal.append(modalHeader, settingsSplit, modalFooter);
    this.settingsBackdrop.appendChild(settingsModal);

    this.loadingScreen = document.createElement('div');
    this.loadingScreen.className = 'ui-loading-screen ui-interactive';
    const spinnerEl = document.createElement('div');
    spinnerEl.className = 'ui-loading-spinner';
    this.loadingTextEl = document.createElement('span');
    this.bindTranslation(() => {
      this.loadingTextEl.textContent = this.activeLoadingProviderName
        ? t('loadingProvider', { name: this.activeLoadingProviderName })
        : t('loading');
    });
    this.loadingScreen.append(spinnerEl, this.loadingTextEl);

    this.immersiveCornerActions = document.createElement('div');
    this.immersiveCornerActions.className = 'ui-immersive-corner-actions ui-interactive';

    this.customViewSceneSelect = document.createElement('select');
    this.customViewSceneSelect.className = 'ui-detached-scene-select';
    this.bindTranslation(() => {
      this.customViewSceneSelect.setAttribute('aria-label', t('customView'));
      // Nomes das cenas também são traduzidos.
      if (this.latestStoreState) this.renderImmersiveControls();
    });
    this.customViewSceneSelect.addEventListener('change', () => {
      void bridge.sendCommand({ type: 'scene.select', sceneId: this.customViewSceneSelect.value });
    });

    this.sceneTuneBtn = document.createElement('button');
    this.sceneTuneBtn.type = 'button';
    this.sceneTuneBtn.className = 'ui-custom-view-tune-btn';
    this.sceneTuneBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg><span></span>`;
    this.bindTranslation(() => {
      this.sceneTuneBtn.querySelector('span')!.textContent = t('sceneTune');
    });
    this.sceneTuneBtn.style.display = 'none';
    this.sceneTuneBtn.addEventListener('click', () => {
      this.setSceneTuneOpen(!this.sceneTuneOpen);
    });

    this.customViewDetachBtn = document.createElement('button');
    this.customViewDetachBtn.type = 'button';
    this.customViewDetachBtn.className = 'ui-immersive-corner-btn';
    this.customViewDetachBtn.innerHTML = DETACH_WINDOW_ICON;
    this.bindTranslation(() => {
      const label = t('detachWindow');
      setPopover(this.customViewDetachBtn, label);
      this.customViewDetachBtn.setAttribute('aria-label', label);
    });
    this.customViewDetachBtn.addEventListener('click', () => {
      void this.handleDetachVisualizer();
    });

    this.customViewFullscreenBtn = document.createElement('button');
    this.customViewFullscreenBtn.type = 'button';
    this.customViewFullscreenBtn.className = 'ui-immersive-corner-btn';
    this.bindTranslation(() => {
      this.updateFullscreenButtonState();
    });
    this.customViewFullscreenBtn.addEventListener('click', () => {
      void this.setImmersiveFullscreen(!this.immersiveFullscreen);
    });

    this.immersiveCornerActions.append(
      this.customViewSceneSelect,
      this.sceneTuneBtn,
      this.customViewDetachBtn,
      this.customViewFullscreenBtn,
    );
    this.immersiveCornerActions.addEventListener('pointerenter', () => {
      this.immersiveCornerHovered = true;
      this.clearImmersiveFsIdleTimer();
      this.immersiveCornerActions.classList.remove('is-idle-hidden');
    });
    this.immersiveCornerActions.addEventListener('pointerleave', () => {
      this.immersiveCornerHovered = false;
      if (this.customViewOpen) this.scheduleHideImmersiveFsBtn(3000);
    });

    this.immersiveMediaBar = document.createElement('div');
    this.immersiveMediaBar.className = 'ui-immersive-media-bar ui-interactive';

    const immersivePrevBtn = document.createElement('button');
    immersivePrevBtn.type = 'button';
    immersivePrevBtn.className = 'ui-immersive-media-btn';
    immersivePrevBtn.innerHTML = IMMERSIVE_PREV_ICON;
    this.bindTranslation(() => immersivePrevBtn.setAttribute('aria-label', t('paletteCmdPrevious')));
    immersivePrevBtn.addEventListener('click', () => {
      void bridge.sendCommand({ type: 'playback.prev' });
    });

    this.immersivePlayBtn = document.createElement('button');
    this.immersivePlayBtn.type = 'button';
    this.immersivePlayBtn.className = 'ui-immersive-media-btn is-play';
    this.immersivePlayBtn.innerHTML = IMMERSIVE_PLAY_ICON;
    this.bindTranslation(() => this.immersivePlayBtn.setAttribute('aria-label', t('playPause')));
    this.immersivePlayBtn.addEventListener('click', () => {
      void bridge.sendCommand({ type: 'playback.toggle' });
    });

    const immersiveNextBtn = document.createElement('button');
    immersiveNextBtn.type = 'button';
    immersiveNextBtn.className = 'ui-immersive-media-btn';
    immersiveNextBtn.innerHTML = IMMERSIVE_NEXT_ICON;
    this.bindTranslation(() => immersiveNextBtn.setAttribute('aria-label', t('paletteCmdNext')));
    immersiveNextBtn.addEventListener('click', () => {
      void bridge.sendCommand({ type: 'playback.next' });
    });

    const mediaDivider = document.createElement('span');
    mediaDivider.className = 'ui-immersive-media-divider';

    const volumeWrap = document.createElement('div');
    volumeWrap.className = 'ui-immersive-volume';

    this.immersiveMuteBtn = document.createElement('button');
    this.immersiveMuteBtn.type = 'button';
    this.immersiveMuteBtn.className = 'ui-immersive-media-btn is-mute';
    this.immersiveMuteBtn.innerHTML = IMMERSIVE_VOL_ICON;
    this.bindTranslation(() => this.immersiveMuteBtn.setAttribute('aria-label', t('toggleMute')));
    this.immersiveMuteBtn.addEventListener('click', () => {
      const currentVol = Number(this.immersiveVolumeSlider.value) / 100;
      const nextVol = currentVol > 0 ? 0 : (this.lastNonZeroVolume > 0 ? this.lastNonZeroVolume : 0.8);
      if (currentVol > 0) {
        this.lastNonZeroVolume = currentVol;
      }
      this.immersiveVolumeSlider.value = String(Math.round(nextVol * 100));
      this.immersiveMuteBtn.innerHTML = nextVol <= 0 ? IMMERSIVE_MUTE_ICON : IMMERSIVE_VOL_ICON;
      void bridge.sendCommand({ type: 'playback.volume', value: nextVol });
    });

    this.immersiveVolumeSlider = document.createElement('input');
    this.immersiveVolumeSlider.type = 'range';
    this.immersiveVolumeSlider.min = '0';
    this.immersiveVolumeSlider.max = '100';
    this.immersiveVolumeSlider.value = '80';
    this.immersiveVolumeSlider.className = 'ui-immersive-volume-slider';
    this.bindTranslation(() => this.immersiveVolumeSlider.setAttribute('aria-label', t('volume')));
    this.immersiveVolumeSlider.addEventListener('pointerdown', () => {
      this.immersiveVolumeDragging = true;
    });
    const endVolumeDrag = () => {
      this.immersiveVolumeDragging = false;
    };
    this.immersiveVolumeSlider.addEventListener('pointerup', endVolumeDrag);
    this.immersiveVolumeSlider.addEventListener('pointercancel', endVolumeDrag);
    this.immersiveVolumeSlider.addEventListener('change', endVolumeDrag);
    this.immersiveVolumeSlider.addEventListener('input', () => {
      const vol = Math.max(0, Math.min(1, Number(this.immersiveVolumeSlider.value) / 100));
      if (vol > 0) {
        this.lastNonZeroVolume = vol;
      }
      this.immersiveMuteBtn.innerHTML = vol <= 0 ? IMMERSIVE_MUTE_ICON : IMMERSIVE_VOL_ICON;
      void bridge.sendCommand({ type: 'playback.volume', value: vol });
    });

    volumeWrap.append(this.immersiveMuteBtn, this.immersiveVolumeSlider);
    this.immersiveMediaBar.append(
      immersivePrevBtn,
      this.immersivePlayBtn,
      immersiveNextBtn,
      mediaDivider,
      volumeWrap,
    );
    this.immersiveMediaBar.addEventListener('pointerenter', () => {
      this.immersiveMediaHovered = true;
      this.clearImmersiveFsIdleTimer();
      this.immersiveCornerActions.classList.remove('is-idle-hidden');
      this.immersiveMediaBar.classList.remove('is-idle-hidden');
    });
    this.immersiveMediaBar.addEventListener('pointerleave', () => {
      this.immersiveMediaHovered = false;
      if (this.customViewOpen) this.scheduleHideImmersiveFsBtn(3000);
    });

    // Painel flutuante lateral de Ajuste Fino (Vórtex 3D / Galáxia 3D)
    this.sceneTunePanel = document.createElement('aside');
    this.sceneTunePanel.className = 'ui-scene-tune-panel ui-interactive';

    const tuneHeader = document.createElement('div');
    tuneHeader.className = 'ui-scene-tune-header';
    this.sceneTuneTitleEl = document.createElement('span');
    this.sceneTuneTitleEl.className = 'ui-scene-tune-title';
    const tuneCloseBtn = document.createElement('button');
    tuneCloseBtn.type = 'button';
    tuneCloseBtn.className = 'ui-win-btn';
    tuneCloseBtn.innerHTML = WIN_CLOSE_ICON;
    this.bindTranslation(() => tuneCloseBtn.setAttribute('aria-label', t('close')));
    tuneCloseBtn.addEventListener('click', () => {
      this.setSceneTuneOpen(false);
    });
    tuneHeader.append(this.sceneTuneTitleEl, tuneCloseBtn);

    this.sceneTuneBodyEl = document.createElement('div');
    this.sceneTuneBodyEl.className = 'ui-scene-tune-body';

    const tuneFooter = document.createElement('div');
    tuneFooter.className = 'ui-scene-tune-footer';

    this.sceneTuneCopyBtn = document.createElement('button');
    this.sceneTuneCopyBtn.type = 'button';
    this.sceneTuneCopyBtn.className = 'ui-scene-tune-copy-btn';
    this.sceneTuneCopyBtn.addEventListener('click', () => {
      void this.copySceneTuneParams();
    });

    const tuneResetBtn = document.createElement('button');
    tuneResetBtn.type = 'button';
    tuneResetBtn.className = 'ui-scene-tune-reset-btn';
    tuneResetBtn.addEventListener('click', () => {
      this.resetSceneTuneParams();
    });

    this.bindTranslation(() => {
      this.sceneTuneCopyBtn.textContent = t('sceneTuneCopy');
      tuneResetBtn.textContent = t('sceneTuneReset');
      if (this.sceneTuneRenderedId) this.renderSceneTunePanel(true);
    });

    tuneFooter.append(this.sceneTuneCopyBtn, tuneResetBtn);
    this.sceneTunePanel.append(tuneHeader, this.sceneTuneBodyEl, tuneFooter);

    this.sceneTunePanel.addEventListener('pointerenter', () => {
      this.sceneTuneHovered = true;
      if (this.customViewOpen) this.showImmersiveFullscreenBtn();
    });
    this.sceneTunePanel.addEventListener('pointerleave', () => {
      this.sceneTuneHovered = false;
      if (this.customViewOpen) this.scheduleHideImmersiveFsBtn(3000);
    });
    this.sceneTunePanel.addEventListener('pointermove', () => {
      if (this.customViewOpen) this.showImmersiveFullscreenBtn();
    });

    this.pluginWidgetsRoot = document.createElement('div');
    this.pluginWidgetsRoot.className = 'ui-plugin-widgets-root';

    this.toastContainer = document.createElement('div');
    this.toastContainer.className = 'ui-toast-container';

    this.onboardingModal = new OnboardingModal({
      onClose: () => {
        this.onboardingOpen = false;
        void this.syncWebviewOcclusion();
      },
      onLocaleSelect: (locale) => {
        void this.updateGeneralSetting('language', locale);
      },
    });
    this.bindTranslation(() => {
      this.onboardingModal.refreshTranslations();
    });

    this.commandPalette = new CommandPalette({
      getCommands: () => this.buildPaletteCommands(),
      getSearchCommands: (query) => this.buildPaletteSearchCommands(query),
      getNowPlaying: () => {
        const snapshot = this.lastState?.snapshot;
        if (!snapshot?.track) return null;
        return {
          title: snapshot.track.title,
          artist: snapshot.track.artist,
          coverUrl: snapshot.track.coverUrl ?? null,
          playing: snapshot.playback.status === 'playing',
        };
      },
      onPrevious: () => void bridge.sendCommand({ type: 'playback.prev' }),
      onToggle: () => void bridge.sendCommand({ type: 'playback.toggle' }),
      onNext: () => void bridge.sendCommand({ type: 'playback.next' }),
      onOpenChange: () => void this.syncWebviewOcclusion(),
      onAfterRun: () => void this.syncWebviewOcclusion(),
    });
    this.bindTranslation(() => this.commandPalette.applyTranslations());

    // Links onda://plugins/install: baixa, mostra e só instala se o usuário confirmar.
    this.pluginInstallDialog = new PluginInstallDialog({
      install: async (download) => {
        const installed = await bridge.installPlugin(download.manifestJson, download.entryCode);
        await this.loadPluginsList();
        await this.onPluginsChanged?.();
        this.showToast(t('pluginInstalledToast', { name: installed.manifest.name }));
      },
      onOpenChange: () => void this.syncWebviewOcclusion(),
    });

    this.providerStill = document.createElement('img');
    this.providerStill.className = 'ui-provider-still';
    this.providerStill.alt = '';
    this.providerStill.hidden = true;

    this.root.append(
      this.providerStill,
      this.commandPalette.element,
      this.pluginInstallDialog.element,
      this.headerBar,
      this.immersiveMediaBar,
      this.immersiveCornerActions,
      this.loadingScreen,
      this.pickerContainer,
      this.settingsBackdrop,
      this.dashboardViewEl,
      this.sceneTunePanel,
      this.onboardingModal.element,
      this.pluginWidgetsRoot,
      this.toastContainer,
    );
    this.pickerContainer.style.display = 'none';

    if (!hasSeenOnboarding()) {
      this.onboardingOpen = true;
      this.onboardingModal.setOpen(true);
      void this.syncWebviewOcclusion();
    }

    this.unsubLocaleChanged = onLocaleChange(() => {
      this.applyTranslations();
    });

    this.popoverController = new PopoverTooltipController(this.root);

    document.addEventListener('pointerdown', this.handleDashboardPointerDown);
    window.addEventListener('pointermove', this.handleWindowPointerMove, { passive: true });
    window.addEventListener('keydown', this.handleWindowKeyDown);
    document.addEventListener('fullscreenchange', this.handleFullscreenChange);

    void this.loadGeneralSettings();
    void this.loadAppearanceSettings();
    void this.loadIntegrationSettings();
    void this.loadShortcutSettings();
    void this.loadPlaybackSettings();
    void this.loadPendingPairing();
    void this.refreshWebviewState(true);
    void bridge
      .onProviderLoginClosed((provider) => {
        void this.handleLoginClosed(provider);
      })
      .then((unsub) => {
        this.unsubLoginClosed = unsub;
      });
    void bridge
      .onWebviewStateChanged(() => {
        void this.refreshWebviewState(false);
      })
      .then((unsub) => {
        this.unsubWebviewStateChanged = unsub;
      });
    void this.watchAudioCaptureStatus();
    void this.handleDeepLinks();
    void bridge.onDeepLinkPending(() => void this.handleDeepLinks());
    void bridge
      .onCommandPaletteRequested(() => this.toggleCommandPalette())
      .then((unsub) => {
        this.unsubPaletteRequested = unsub;
      })
      .catch((err) => console.error('Failed to listen command-palette', err));
    void bridge
      .onInsightsChanged(() => {
        void this.handleInsightsChanged();
      })
      .then((unsub) => {
        this.unsubInsightsChanged = unsub;
      })
      .catch((err) => console.error('Failed to listen insights-changed', err));
    void bridge
      .onPairingRequestsChanged(() => {
        void this.loadIntegrationData();
      })
      .then((unsub) => {
        this.unsubPairingChanged = unsub;
      });
  }

  update(state: StoreState): void {
    this.lastState = state;
    this.latestStoreState = state;
    if (state.lastErrorSeq > this.lastShownErrorSeq) {
      this.lastShownErrorSeq = state.lastErrorSeq;
      if (state.lastErrorCode === 'CLIENT_UPDATE_REQUIRED') {
        this.showToast(t('clientUpdateRequiredToast'));
      } else if (state.lastErrorCode === 'DESKTOP_UPDATE_REQUIRED') {
        this.showToast(t('desktopUpdateRequiredToast'));
      }
    }
    this.syncSleepTimer();
    this.renderImmersiveControls();
    this.render();
    this.commandPalette.refresh();
  }

  destroy(): void {
    this.popoverController.destroy();
    this.clearImmersiveFsIdleTimer();
    this.stopDashboardAutoRefresh();
    document.removeEventListener('pointerdown', this.handleDashboardPointerDown);
    window.removeEventListener('pointermove', this.handleWindowPointerMove);
    window.removeEventListener('keydown', this.handleWindowKeyDown);
    document.removeEventListener('fullscreenchange', this.handleFullscreenChange);
    this.unsubLoginClosed?.();
    this.unsubLoginClosed = null;
    this.unsubWebviewStateChanged?.();
    this.unsubWebviewStateChanged = null;
    this.unsubInsightsChanged?.();
    this.unsubInsightsChanged = null;
    this.unsubAudioCapture?.();
    this.unsubAudioCapture = null;
    this.unsubUpdater?.();
    this.unsubUpdater = null;
    this.unsubPaletteRequested?.();
    this.unsubPaletteRequested = null;
    this.unsubPairingChanged?.();
    this.unsubPairingChanged = null;
    this.unsubLocaleChanged?.();
    this.unsubLocaleChanged = null;
    this.translatableUpdaters = [];
    this.root.innerHTML = '';
  }

  private bindTranslation(updater: () => void): void {
    this.translatableUpdaters.push(updater);
    updater();
  }

  private applyTranslations(): void {
    for (const updater of this.translatableUpdaters) {
      updater();
    }
    this.renderPendingPairing();
    this.renderConnectedDevices();
    this.render();
  }

  /** Botão só com ícone; o texto aparece no popover e para leitores de tela. */
  private createIconButton(iconSvg: string, labelKey: TranslationKey): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ui-mini-btn ui-mini-btn--icon';
    btn.innerHTML = iconSvg;
    this.bindTranslation(() => {
      setPopover(btn, t(labelKey));
      btn.setAttribute('aria-label', t(labelKey));
    });
    return btn;
  }

  private flashCopiedIcon(btn: HTMLButtonElement, labelKey: TranslationKey): void {
    btn.innerHTML = CHECK_ICON;
    flashPopover(btn, t('copiedToken'));
    window.setTimeout(() => {
      btn.innerHTML = COPY_ICON;
      setPopover(btn, t(labelKey));
    }, 1500);
  }

  private formatClock(ms: number): string {
    return new Intl.DateTimeFormat(getLocale(), { hour: '2-digit', minute: '2-digit' }).format(ms);
  }

  private setSleepTimer(minutes: number): void {
    void bridge.sendCommand({ type: 'sleepTimer.set', minutes });
    this.showToast(
      minutes > 0
        ? t('sleepTimerSetToast', { time: this.formatClock(Date.now() + minutes * 60_000) })
        : t('sleepTimerCanceledToast'),
    );
  }

  private syncSleepTimer(): void {
    const endsAt = this.lastState?.snapshot?.sleepTimerEndsAt ?? null;
    this.sleepTimerEndsAt = endsAt;
    this.sleepTimerBtn.hidden = !endsAt;
    this.syncSleepTimerSelect(endsAt);
    if (!endsAt) return;
    const time = this.formatClock(endsAt);
    this.sleepTimerBtn.innerHTML = `${MOON_ICON}<span>${time}</span>`;
    setPopover(this.sleepTimerBtn, t('sleepTimerBadge', { time }));
    this.sleepTimerBtn.setAttribute('aria-label', t('sleepTimerBadge', { time }));
  }

  private syncSleepTimerSelect(endsAt: number | null): void {
    const select = this.sleepTimerSelect;
    if (!select) return;
    const options: Array<[string, string]> = [];
    if (endsAt) options.push(['active', t('sleepTimerActiveOption', { time: this.formatClock(endsAt) })]);
    options.push(['0', t(endsAt ? 'sleepTimerCancel' : 'sleepTimerOffOption')]);
    for (const minutes of SLEEP_TIMER_OPTIONS) options.push([String(minutes), `${minutes} min`]);
    const signature = options.map(([value, label]) => value + label).join('|');
    if (select.dataset.signature === signature) return;
    select.dataset.signature = signature;
    select.replaceChildren(
      ...options.map(([value, label]) => {
        const opt = document.createElement('option');
        opt.value = value;
        opt.textContent = label;
        return opt;
      }),
    );
    select.value = endsAt ? 'active' : '0';
  }

  /** Linha de Configurações > Geral > Atualizações: versão atual, situação e botão. */
  private createUpdatesRow(): HTMLDivElement {
    const container = document.createElement('div');
    container.className = 'ui-setting-switch-container';
    const row = document.createElement('div');
    row.className = 'ui-setting-switch-row ui-updates-row';
    const textWrap = document.createElement('div');
    textWrap.className = 'ui-setting-switch-text';
    const titleEl = document.createElement('div');
    titleEl.className = 'ui-setting-label';
    const statusEl = document.createElement('div');
    statusEl.className = 'ui-setting-hint';
    statusEl.setAttribute('aria-live', 'polite');
    textWrap.append(titleEl, statusEl);

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ui-setting-action-btn';
    row.append(textWrap, button);
    container.appendChild(row);

    let version: string | null = null;
    const render = (): void => {
      const state = updater.current;
      titleEl.textContent = version ? t('updatesVersion', { version }) : t('sectionUpdates');
      statusEl.textContent = this.updaterStatusText(state);
      const ready = state.kind === 'ready' || state.kind === 'installing';
      button.textContent = ready ? t('updatesRestartBtn') : t('updatesCheckBtn');
      button.classList.toggle('is-primary', ready);
      button.disabled =
        state.kind === 'checking' || state.kind === 'downloading' || state.kind === 'installing';
    };

    button.addEventListener('click', () => {
      if (updater.current.kind === 'ready') void this.installUpdate();
      else void updater.checkAndDownload(true);
    });

    this.bindTranslation(render);
    void updater.appVersion().then((v) => {
      version = v;
      render();
    });
    this.unsubUpdater = updater.subscribe((state) => {
      render();
      this.syncUpdateBanner(state);
    });
    updater.startAutoCheck();
    return container;
  }

  private updaterStatusText(state: UpdaterState): string {
    switch (state.kind) {
      case 'checking':
        return t('updatesChecking');
      case 'up-to-date':
        return t('updatesUpToDate');
      case 'downloading':
        return state.progress === null
          ? t('updatesDownloading', { version: state.version })
          : t('updatesDownloadingProgress', {
              version: state.version,
              percent: Math.round(state.progress * 100),
            });
      case 'ready':
        return t('updatesReady', { version: state.version });
      case 'installing':
        return t('updatesInstalling', { version: state.version });
      case 'error':
        return t('updatesError');
      default:
        return t('updatesHintIdle');
    }
  }

  /** Aviso fixo sobre os toasts quando uma versão nova já foi baixada. */
  private syncUpdateBanner(state: UpdaterState): void {
    const show = state.kind === 'ready' && this.updateBannerDismissedFor !== state.version;
    if (!show) {
      if (state.kind !== 'installing') {
        this.updateBannerEl?.remove();
        this.updateBannerEl = null;
      }
      return;
    }
    if (this.updateBannerEl) return;

    const version = state.version;
    const banner = document.createElement('div');
    banner.className = 'ui-toast-item ui-update-banner';
    banner.setAttribute('role', 'status');
    const text = document.createElement('span');
    const laterBtn = document.createElement('button');
    laterBtn.type = 'button';
    laterBtn.className = 'ui-update-banner-btn';
    const restartBtn = document.createElement('button');
    restartBtn.type = 'button';
    restartBtn.className = 'ui-update-banner-btn is-primary';
    this.bindTranslation(() => {
      text.textContent = t('updateBannerText', { version });
      laterBtn.textContent = t('updateLater');
      restartBtn.textContent = t('updatesRestartBtn');
    });
    laterBtn.addEventListener('click', () => {
      this.updateBannerDismissedFor = version;
      banner.remove();
      this.updateBannerEl = null;
    });
    restartBtn.addEventListener('click', () => {
      restartBtn.disabled = true;
      laterBtn.disabled = true;
      void this.installUpdate().finally(() => {
        restartBtn.disabled = false;
        laterBtn.disabled = false;
      });
    });
    banner.append(text, laterBtn, restartBtn);
    this.toastContainer.appendChild(banner);
    this.updateBannerEl = banner;
  }

  private async installUpdate(): Promise<void> {
    try {
      await updater.installAndRestart();
    } catch {
      this.showToast(t('updatesInstallFailed'), 6000);
    }
  }

  private createSettingSelectRow(
    titleKey: TranslationKey,
    descriptionKey?: TranslationKey,
  ): { row: HTMLDivElement; select: HTMLSelectElement } {
    const container = document.createElement('div');
    container.className = 'ui-setting-switch-container';
    const row = document.createElement('label');
    row.className = 'ui-setting-switch-row';
    const textWrap = document.createElement('div');
    textWrap.className = 'ui-setting-switch-text';
    const titleEl = document.createElement('div');
    titleEl.className = 'ui-setting-label';
    const descEl = document.createElement('div');
    descEl.className = 'ui-setting-hint';
    this.bindTranslation(() => {
      titleEl.textContent = t(titleKey);
      if (descriptionKey) descEl.textContent = t(descriptionKey);
    });
    textWrap.append(titleEl);
    if (descriptionKey) textWrap.append(descEl);

    const select = document.createElement('select');
    select.className = 'ui-setting-select';
    row.append(textWrap, select);
    container.appendChild(row);
    return { row: container, select };
  }

  private createSettingSwitchRow(
    titleKey: TranslationKey,
    descriptionKey: TranslationKey,
    onChange: (checked: boolean) => void,
  ): { row: HTMLDivElement; checkbox: HTMLInputElement } {
    const row = document.createElement('label');
    row.className = 'ui-setting-switch-row';

    const leftWrap = document.createElement('div');
    leftWrap.className = 'ui-setting-switch-left';

    const textWrap = document.createElement('div');
    textWrap.className = 'ui-setting-switch-text';
    const titleEl = document.createElement('div');
    titleEl.className = 'ui-setting-label';
    const descEl = document.createElement('div');
    descEl.className = 'ui-setting-hint';
    this.bindTranslation(() => {
      titleEl.textContent = t(titleKey);
      descEl.textContent = t(descriptionKey);
    });
    textWrap.append(titleEl, descEl);

    leftWrap.appendChild(textWrap);

    const switchWrap = document.createElement('span');
    switchWrap.className = 'ui-switch';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.addEventListener('change', () => {
      onChange(checkbox.checked);
    });
    const slider = document.createElement('span');
    slider.className = 'ui-switch-slider';
    switchWrap.append(checkbox, slider);

    const container = document.createElement('div');
    container.className = 'ui-setting-switch-container';
    row.append(leftWrap, switchWrap);
    container.appendChild(row);

    return { row: container, checkbox };
  }

  private toggleCommandPalette(): void {
    if (this.onboardingOpen) return;
    this.commandPalette.toggle();
  }

  /** Fecha configurações e estatísticas antes de um comando trocar de tela. */
  private async closePanels(): Promise<void> {
    if (this.settingsOpen) await this.setSettingsOpen(false);
    if (this.dashboardOpen) await this.setDashboardOpen(false);
  }

  /** Ações do próprio app; as fixadas por padrão ficam na barra até o usuário mudar. */
  private registerAppActions(): void {
    const app = { source: ONDA_SOURCE, group: 'views' as const };
    // Primeira do menu: volta para a tela normal da fonte e mostra onde o usuário está.
    this.actions.register({
      ...app,
      id: 'view.player',
      title: () => t('playerView'),
      iconSvg: PLAYER_VIEW_ICON,
      keywords: 'player inicio home voltar back fonte source tela normal',
      isActive: () => !this.customViewOpen && !this.dashboardOpen && !this.settingsOpen,
      run: async () => {
        await this.closePanels();
        if (this.customViewOpen) await this.setCustomViewOpen(false);
      },
    });
    this.actions.register({
      ...app,
      id: 'view.immersive',
      title: () => t('customView'),
      iconSvg: CUSTOM_VIEW_ICON,
      keywords: 'visualizador visualizer immersive cena',
      pinnedByDefault: true,
      isActive: () => this.customViewOpen,
      run: async () => {
        const next = !this.customViewOpen;
        await this.closePanels();
        await this.setCustomViewOpen(next);
      },
    });
    this.actions.register({
      ...app,
      id: 'view.stats',
      title: () => t('tabDashboard'),
      iconSvg: STATS_ICON,
      keywords: 'stats insights historico history dashboard telemetria',
      pinnedByDefault: true,
      isActive: () => this.dashboardOpen,
      run: () => this.setDashboardOpen(!this.dashboardOpen),
    });
    this.actions.register({
      ...app,
      id: 'view.miniplayer',
      title: () => t('miniplayer'),
      iconSvg: MINIPLAYER_ICON,
      keywords: 'mini janela window pip',
      pinnedByDefault: true,
      run: () => bridge.openMiniplayer(),
    });
  }

  /** A fonte em uso (ou a padrão) primeiro, depois as outras com sessão salva. */
  private buildPaletteSearchCommands(query: string): PaletteCommand[] {
    if (!query) return [];
    const { providers, activeProvider, defaultProvider } = this.webviewState;
    const rank = (p: WebProviderInfo): number =>
      (p.id === activeProvider ? 4 : 0) +
      (p.id === defaultProvider ? 2 : 0) +
      (p.hasSession ? 1 : 0);
    // O Qobuz não aceita o texto da busca pelo endereço.
    const ranked = providers
      .filter((p) => p.id !== 'qobuz')
      .sort((a, b) => rank(b) - rank(a));
    const known = ranked.filter((p) => rank(p) > 0);
    return (known.length > 0 ? known : ranked).slice(0, 3).map((provider) => ({
      id: `search.${provider.id}`,
      group: 'sources',
      title: t('paletteCmdSearch', { query, name: provider.name }),
      iconSvg: PROVIDER_BRANDS[provider.id]?.iconSvg ?? PALETTE_ICONS.search,
      accent: PROVIDER_BRANDS[provider.id]?.accent,
      transient: true,
      run: () => this.searchInProvider(provider.id, query),
    }));
  }

  private async searchInProvider(id: ProviderId, query: string): Promise<void> {
    const before = await bridge.getWebviewState();
    const provider = before.providers.find((p) => p.id === id);
    if (!provider) return;
    const fresh = before.activeProvider !== id || !provider.isLoaded;
    await this.closePanels();
    if (this.customViewOpen) await this.setCustomViewOpen(false);
    if (fresh || before.viewMode !== 'webview') await this.openProvider(provider);
    await bridge.searchProvider(id, query, fresh);
  }

  private buildPaletteCommands(): PaletteCommand[] {
    const snapshot = this.lastState?.snapshot ?? null;
    const commands: PaletteCommand[] = [];
    const onOff = (on: boolean): Pick<PaletteCommand, 'badge' | 'active'> => ({
      badge: t(on ? 'paletteOn' : 'paletteOff'),
      active: on,
    });

    if (snapshot?.track) {
      const { playback } = snapshot;
      const playing = playback.status === 'playing';
      commands.push(
        {
          id: 'playback.toggle',
          group: 'playback',
          title: t(playing ? 'paletteCmdPause' : 'paletteCmdPlay'),
          iconSvg: playing ? PALETTE_ICONS.pause : PALETTE_ICONS.play,
          keywords: 'play pause tocar reproduzir pausar parar',
          run: () => bridge.sendCommand({ type: 'playback.toggle' }),
        },
        {
          id: 'playback.next',
          group: 'playback',
          title: t('paletteCmdNext'),
          iconSvg: PALETTE_ICONS.next,
          keywords: 'next skip pular avancar musica',
          run: () => bridge.sendCommand({ type: 'playback.next' }),
        },
        {
          id: 'playback.prev',
          group: 'playback',
          title: t('paletteCmdPrevious'),
          iconSvg: PALETTE_ICONS.previous,
          keywords: 'previous back voltar musica',
          run: () => bridge.sendCommand({ type: 'playback.prev' }),
        },
        {
          id: 'playback.like',
          group: 'playback',
          title: t(playback.liked ? 'paletteCmdUnlike' : 'paletteCmdLike'),
          iconSvg: PALETTE_ICONS.like,
          keywords: 'like favoritar favorite gostei',
          run: () => bridge.sendCommand({ type: 'playback.like' }),
        },
        {
          id: 'playback.shuffle',
          group: 'playback',
          title: t('paletteCmdShuffle'),
          iconSvg: PALETTE_ICONS.shuffle,
          keywords: 'shuffle random embaralhar',
          ...onOff(playback.shuffle),
          run: () => bridge.sendCommand({ type: 'playback.shuffle' }),
        },
        {
          id: 'playback.repeat',
          group: 'playback',
          title: t('paletteCmdRepeat'),
          iconSvg: PALETTE_ICONS.repeat,
          keywords: 'repeat loop repetir',
          ...onOff(playback.repeat !== 'off'),
          ...(playback.repeat === 'track' ? { badge: t('paletteRepeatTrack') } : {}),
          run: () => bridge.sendCommand({ type: 'playback.repeat' }),
        },
      );
    }

    for (const minutes of SLEEP_TIMER_OPTIONS) {
      commands.push({
        id: `sleep.${minutes}`,
        group: 'playback',
        title: t('sleepTimerIn', { minutes }),
        iconSvg: MOON_ICON,
        keywords: 'sleep timer dormir sono temporizador sueño minuteur sommeil',
        run: () => this.setSleepTimer(minutes),
      });
    }
    if (this.sleepTimerEndsAt) {
      commands.push({
        id: 'sleep.cancel',
        group: 'playback',
        title: t('sleepTimerCancel'),
        iconSvg: MOON_ICON,
        badge: this.formatClock(this.sleepTimerEndsAt),
        active: true,
        keywords: 'sleep timer dormir sono temporizador sueño minuteur sommeil',
        run: () => this.setSleepTimer(0),
      });
    }

    const { providers, activeProvider, viewMode } = this.webviewState;
    const rank = (p: WebProviderInfo): number =>
      (p.id === activeProvider ? 2 : 0) + (p.hasSession ? 1 : 0);
    for (const provider of [...providers].sort((a, b) => rank(b) - rank(a))) {
      const brand = PROVIDER_BRANDS[provider.id];
      const active = viewMode === 'webview' && provider.id === activeProvider;
      commands.push({
        id: `source.${provider.id}`,
        group: 'sources',
        title: t('paletteCmdOpenSource', { name: provider.name }),
        iconSvg: brand?.iconSvg ?? PALETTE_ICONS.grid,
        accent: brand?.accent,
        badge: active ? t('paletteActive') : provider.hasSession ? t('connectedBadge') : undefined,
        active,
        keywords: 'fonte source fuente',
        run: async () => {
          if (this.settingsOpen) await this.setSettingsOpen(false);
          if (!active) {
            await this.openProvider(provider);
            return;
          }
          // Já é a fonte em uso: só volta para ela, sem recarregar.
          await this.closePanels();
          if (this.customViewOpen) await this.setCustomViewOpen(false);
        },
      });
    }
    commands.push({
      id: 'source.choose',
      group: 'sources',
      title: t('paletteCmdChooseSource'),
      iconSvg: PALETTE_ICONS.grid,
      keywords: 'trocar switch inicio home',
      run: async () => {
        if (this.settingsOpen) await this.setSettingsOpen(false);
        await this.showProviderPicker();
      },
    });

    // Modos de exibição e ações de plugin vêm da mesma lista da barra do topo.
    for (const action of this.actions.list()) {
      const active = action.isActive?.();
      commands.push({
        id: action.id,
        group: action.group,
        title: actionTitle(action),
        iconSvg: action.iconSvg,
        keywords: [action.keywords, action.sourceLabel].filter(Boolean).join(' '),
        ...(active === undefined ? {} : onOff(active)),
        run: () => action.run(),
      });
    }
    // Tem botão próprio dentro do Modo Imersivo; fora dele, só pela paleta.
    commands.push({
      id: 'view.detach',
      group: 'views',
      title: t('detachWindow'),
      iconSvg: DETACH_WINDOW_ICON,
      keywords: 'visualizador visualizer monitor',
      run: async () => {
        await this.closePanels();
        await this.handleDetachVisualizer();
      },
    });

    for (const scene of this.lastState?.catalog ?? []) {
      const active = this.customViewOpen && snapshot?.scene.sceneId === scene.id;
      commands.push({
        id: `scene.${scene.id}`,
        group: 'scenes',
        title: t('paletteCmdScene', { name: sceneName(scene) }),
        iconSvg: PALETTE_ICONS.scene,
        badge: active ? t('paletteActive') : undefined,
        active,
        keywords: 'visual imersivo immersive',
        run: async () => {
          await this.closePanels();
          await bridge.sendCommand({ type: 'scene.select', sceneId: scene.id });
          if (!this.customViewOpen) await this.setCustomViewOpen(true);
        },
      });
    }

    const toggle = (
      id: string,
      titleKey: TranslationKey,
      checkbox: HTMLInputElement,
      keywords: string,
    ): PaletteCommand => ({
      id: `setting.${id}`,
      group: 'settings',
      title: t(titleKey),
      iconSvg: PALETTE_ICONS.toggle,
      keywords,
      ...onOff(checkbox.checked),
      // Passa pelo mesmo caminho do clique nas configurações.
      run: () => checkbox.click(),
    });
    commands.push(
      toggle('mcp', 'mcpTitle', this.mcpCheckbox, 'mcp ia ai claude assistente'),
      toggle('discord', 'discordTitle', this.discordRpcCheckbox, 'discord status'),
    );
    for (const tab of SETTINGS_TABS) {
      commands.push({
        id: `settings.${tab.id}`,
        group: 'settings',
        title: t('paletteCmdSettingsTab', { name: t(tab.labelKey) }),
        iconSvg: tab.iconSvg,
        keywords: `settings ajustes preferencias ${SETTINGS_TAB_KEYWORDS[tab.id] ?? ''}`,
        run: async () => {
          this.setActiveSettingsTab(tab.id);
          await this.setSettingsOpen(true);
        },
      });
    }
    return commands;
  }

  private setActiveSettingsTab(tabId: SettingsTabId): void {
    this.activeSettingsTab = tabId;
    for (const [id, btn] of this.settingsTabButtons.entries()) {
      btn.classList.toggle('is-active', id === tabId);
    }
    for (const [id, panel] of this.settingsTabPanels.entries()) {
      panel.style.display = id === tabId ? 'flex' : 'none';
    }
    if (tabId === 'companion') {
      void this.loadIntegrationData();
    } else if (tabId === 'plugins') {
      void this.loadPluginsList();
    }
    this.syncDevicesAutoRefresh();
  }

  private async loadIntegrationSettings(): Promise<void> {
    try {
      this.integrationSettings = await bridge.getIntegrationSettings();
      this.discordRpcCheckbox.checked = this.integrationSettings.discordRichPresence;
      this.mcpCheckbox.checked = this.integrationSettings.mcpEnabled;
      await this.refreshMcpInfo();
    } catch (err) {
      console.error('Failed to load integration settings', err);
    }
  }

  private async refreshMcpInfo(): Promise<void> {
    try {
      this.mcpInfo = await bridge.getMcpInfo();
      this.renderMcpCard();
    } catch (err) {
      console.error('Failed to load MCP info', err);
    }
  }

  private renderMcpCard(): void {
    const info = this.mcpInfo;
    const visible = Boolean(info?.enabled && info.token);
    this.mcpCardEl.style.display = visible ? 'flex' : 'none';
    if (info) {
      this.mcpUrlEl.textContent = info.url;
      this.mcpCommandEl.textContent = info.command ? mcpStdioCommand(info.command) : '';
      this.mcpCommandEl.title = this.mcpCommandEl.textContent;
      this.mcpTokenEl.textContent = info.token;
    }
  }

  private buildMcpConfigJson(info: McpInfo): string {
    return JSON.stringify(
      {
        mcpServers: {
          onda: {
            url: info.url,
            headers: { Authorization: `Bearer ${info.token}` },
          },
        },
      },
      null,
      2,
    );
  }

  private async updateIntegrationSetting<K extends keyof IntegrationSettings>(
    key: K,
    value: IntegrationSettings[K],
  ): Promise<void> {
    this.integrationSettings = {
      ...this.integrationSettings,
      [key]: value,
    };
    try {
      this.integrationSettings = await bridge.setIntegrationSettings(this.integrationSettings);
      this.discordRpcCheckbox.checked = this.integrationSettings.discordRichPresence;
      this.mcpCheckbox.checked = this.integrationSettings.mcpEnabled;
      await this.refreshMcpInfo();
    } catch (err) {
      console.error('Failed to save integration settings', err);
    }
  }

  private formatRelativeTime(epochMs: number): string {
    const diffSec = Math.max(0, Math.floor((Date.now() - epochMs) / 1000));
    if (diffSec < 10) return t('timeNow');
    if (diffSec < 60) return t('timeSecondsAgo', { n: diffSec });
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return t('timeMinutesAgo', { n: mins });
    const hours = Math.floor(mins / 60);
    if (hours < 48) return t('timeHoursAgo', { n: hours });
    return t('timeDaysAgo', { n: Math.floor(hours / 24) });
  }

  private async loadShortcutSettings(): Promise<void> {
    try {
      this.shortcutSettings = await bridge.getShortcutSettings();
      this.doubleTapPlayPauseCheckbox.checked = this.shortcutSettings.doubleTapPlayPauseWindow;
      this.hotkeySettings.setHotkeys(this.shortcutSettings.hotkeys);
    } catch (err) {
      console.error('Failed to load shortcut settings', err);
    }
  }

  private async updateShortcutSetting<K extends keyof ShortcutSettings>(
    key: K,
    value: ShortcutSettings[K],
  ): Promise<void> {
    this.shortcutSettings = {
      ...this.shortcutSettings,
      [key]: value,
    };
    try {
      this.shortcutSettings = await bridge.setShortcutSettings(this.shortcutSettings);
      this.doubleTapPlayPauseCheckbox.checked = this.shortcutSettings.doubleTapPlayPauseWindow;
    } catch (err) {
      console.error('Failed to save shortcut settings', err);
    }
  }

  private renderAudioCaptureNotice(): void {
    const status = this.audioCaptureStatus;
    this.audioCaptureNotice.hidden = status === 'ok';
    const keys: Record<Exclude<AudioCaptureStatus, 'ok'>, TranslationKey> = {
      unsupported: 'audioCaptureUnsupported',
      failed: 'audioCaptureFailed',
      silent: 'audioCaptureSilent',
    };
    this.audioCaptureNotice.textContent = status === 'ok' ? '' : t(keys[status]);
  }

  private setAudioCaptureStatus(status: AudioCaptureStatus): void {
    if (status === this.audioCaptureStatus) return;
    this.audioCaptureStatus = status;
    this.renderAudioCaptureNotice();
    if (status === 'failed') {
      this.showToast(t('audioCaptureFailed'), 8000);
    } else if (status === 'silent') {
      this.showToast(t('audioCaptureSilent'), 12000);
    } else if (status === 'unsupported') {
      // Limitação permanente do sistema: avisa uma vez; o aviso fica nas configurações.
      const key = 'onda.audioCaptureUnsupportedNotified';
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, '1');
      this.showToast(t('audioCaptureUnsupported'), 12000);
    }
  }

  private async watchAudioCaptureStatus(): Promise<void> {
    try {
      this.unsubAudioCapture = await bridge.onAudioCaptureStatus((status) =>
        this.setAudioCaptureStatus(status),
      );
      this.setAudioCaptureStatus(await bridge.getAudioCaptureStatus());
    } catch (err) {
      console.error('Failed to watch audio capture status', err);
    }
  }

  private syncAudioOutputSelect(): void {
    const selected = this.playbackSettings.audioOutputDevice ?? '';
    this.audioOutputSelect.replaceChildren();

    const defaultOpt = document.createElement('option');
    defaultOpt.value = '';
    defaultOpt.textContent = t('audioOutputDefault');
    this.audioOutputSelect.appendChild(defaultOpt);

    for (const device of this.audioOutputDevices) {
      const opt = document.createElement('option');
      opt.value = device;
      opt.textContent = device;
      this.audioOutputSelect.appendChild(opt);
    }

    if (selected && !this.audioOutputDevices.includes(selected)) {
      const savedOpt = document.createElement('option');
      savedOpt.value = selected;
      savedOpt.textContent = selected;
      this.audioOutputSelect.appendChild(savedOpt);
    }

    this.audioOutputSelect.value = selected;
  }

  private syncPlaybackControls(): void {
    this.taskbarProgressCheckbox.checked = this.playbackSettings.taskbarProgress;
    this.syncAudioOutputSelect();
    this.mobileQualitySelect.value = this.playbackSettings.mobileStreamQuality || 'high';
  }

  private async loadAudioOutputDevices(): Promise<void> {
    try {
      this.audioOutputDevices = await bridge.listAudioOutputDevices();
      this.syncAudioOutputSelect();
    } catch (err) {
      console.error('Failed to list audio output devices', err);
    }
  }

  private async loadPlaybackSettings(): Promise<void> {
    try {
      this.playbackSettings = await bridge.getPlaybackSettings();
      this.syncPlaybackControls();
      void this.loadAudioOutputDevices();
    } catch (err) {
      console.error('Failed to load playback settings', err);
    }
  }

  private async updatePlaybackSetting<K extends keyof PlaybackSettings>(
    key: K,
    value: PlaybackSettings[K],
  ): Promise<void> {
    this.playbackSettings = {
      ...this.playbackSettings,
      [key]: value,
    };
    try {
      this.playbackSettings = await bridge.setPlaybackSettings(this.playbackSettings);
      this.syncPlaybackControls();
    } catch (err) {
      console.error('Failed to save playback settings', err);
    }
  }

  private async loadPendingPairing(): Promise<void> {
    try {
      this.pendingPairing = await bridge.getPendingPairingRequests();
      this.renderPendingPairing();
    } catch (err) {
      console.error('Failed to load pending pairing requests', err);
    }
  }

  private devicesRefreshTimer: number | null = null;

  /** Lista de dispositivos ao vivo enquanto a aba está aberta (sem botão "Atualizar"). */
  private syncDevicesAutoRefresh(): void {
    const visible = this.settingsOpen && this.activeSettingsTab === 'companion';
    if (visible && this.devicesRefreshTimer === null) {
      this.devicesRefreshTimer = window.setInterval(() => void this.refreshConnectedDevices(), 5000);
    } else if (!visible && this.devicesRefreshTimer !== null) {
      window.clearInterval(this.devicesRefreshTimer);
      this.devicesRefreshTimer = null;
    }
  }

  private async loadIntegrationData(): Promise<void> {
    try {
      const [devices, pending, pairing] = await Promise.all([
        bridge.getConnectedDevices(),
        bridge.getPendingPairingRequests(),
        bridge.getPairingInfo(),
      ]);
      this.connectedDevices = devices;
      this.pendingPairing = pending;
      this.currentPairingToken = pairing.token;
      this.hasPairingUrl = true;
      if (pairing.deviceName) {
        this.currentPairingDeviceName = pairing.deviceName;
        this.pairingTitleEl.textContent = pairing.deviceName;
      }
      this.pairingQrEl.innerHTML = pairing.qrSvg;
      this.pairingUrlEl.textContent = pairing.httpBaseUrl;
      this.pairingTokenEl.textContent = pairing.token;
      this.renderPendingPairing();
      this.renderConnectedDevices();
    } catch (err) {
      console.error('Failed to load integration data', err);
    }
  }

  private async respondPairing(requestId: string, approve: boolean): Promise<void> {
    try {
      this.pendingPairing = await bridge.respondPairingRequest(requestId, approve);
      this.connectedDevices = await bridge.getConnectedDevices();
      this.renderPendingPairing();
      this.renderConnectedDevices();
    } catch (err) {
      console.error('Failed to respond to pairing request', err);
    }
  }

  private renderPendingPairing(): void {
    const hasPending = this.pendingPairing.length > 0;
    this.settingsBtn.classList.toggle('has-badge', hasPending);
    this.settingsTabButtons.get('companion')?.classList.toggle('has-badge', hasPending);

    this.pendingPairingListEl.innerHTML = '';
    this.pendingPairingSectionEl.style.display = hasPending ? 'flex' : 'none';

    for (const req of this.pendingPairing) {
      const card = document.createElement('div');
      card.className = 'ui-device-card ui-device-card--pending';

      const info = document.createElement('div');
      info.className = 'ui-device-info';
      const nameEl = document.createElement('div');
      nameEl.className = 'ui-setting-label';
      nameEl.textContent = req.deviceName;
      const metaEl = document.createElement('div');
      metaEl.className = 'ui-device-meta';
      metaEl.textContent = t('pairingCodeMeta', { code: req.code, ip: req.ip });
      info.append(nameEl, metaEl);

      const actions = document.createElement('div');
      actions.className = 'ui-provider-card-actions';

      const approveBtn = document.createElement('button');
      approveBtn.type = 'button';
      approveBtn.className = 'ui-mini-btn ui-mini-btn--primary';
      approveBtn.textContent = t('allow');
      approveBtn.addEventListener('click', () => {
        void this.respondPairing(req.requestId, true);
      });

      const denyBtn = document.createElement('button');
      denyBtn.type = 'button';
      denyBtn.className = 'ui-mini-btn ui-mini-btn--danger';
      denyBtn.textContent = t('deny');
      denyBtn.addEventListener('click', () => {
        void this.respondPairing(req.requestId, false);
      });

      actions.append(approveBtn, denyBtn);
      card.append(info, actions);
      this.pendingPairingListEl.appendChild(card);
    }
  }

  private async revokeDevice(deviceId: string): Promise<void> {
    try {
      this.connectedDevices = await bridge.revokeConnectedDevice(deviceId);
      this.renderConnectedDevices();
    } catch (err) {
      console.error('Failed to revoke connected device', err);
    }
  }

  private renderConnectedDevices(): void {
    this.devicesListEl.replaceChildren();
    this.devicesSubtabs?.setCount(1, this.connectedDevices.length);
    if (this.connectedDevices.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'ui-settings-placeholder ui-devices-empty';
      const title = document.createElement('div');
      title.className = 'ui-settings-placeholder-title';
      title.textContent = t('noDevicesTitle');
      const desc = document.createElement('div');
      desc.className = 'ui-settings-placeholder-desc';
      desc.textContent = t('noDevicesDesc');
      const goPhone = document.createElement('button');
      goPhone.type = 'button';
      goPhone.className = 'ui-mini-btn ui-mini-btn--primary';
      goPhone.textContent = t('connectPhoneBtn');
      goPhone.addEventListener('click', () => this.devicesSubtabs.select(0));
      empty.append(title, desc, goPhone);
      this.devicesListEl.appendChild(empty);
      return;
    }

    const online = this.connectedDevices.filter((d) => d.online);
    const paired = this.connectedDevices.filter((d) => !d.online);
    for (const [titleKey, group] of [
      ['devicesOnlineGroup', online],
      ['devicesPairedGroup', paired],
    ] as const) {
      if (group.length === 0) continue;
      const heading = document.createElement('div');
      heading.className = 'ui-devices-group-title';
      heading.textContent = `${t(titleKey)} · ${group.length}`;
      this.devicesListEl.appendChild(heading);
      for (const dev of group) this.devicesListEl.appendChild(this.createDeviceCard(dev));
    }
  }

  private createDeviceCard(dev: ConnectedDevice): HTMLElement {
    const card = document.createElement('div');
    card.className = `ui-device-card${dev.online ? ' is-online' : ''}`;

    const icon = document.createElement('span');
    icon.className = 'ui-device-icon';
    icon.innerHTML = this.isPhoneDevice(dev) ? DEVICE_PHONE_ICON : DEVICE_APP_ICON;

    const info = document.createElement('div');
    info.className = 'ui-device-info';
    const nameEl = document.createElement('div');
    nameEl.className = 'ui-setting-label';
    nameEl.textContent = dev.name;
    const metaEl = document.createElement('div');
    metaEl.className = 'ui-device-meta';
    metaEl.textContent = dev.online
      ? t('online')
      : t('lastSeen', { time: this.formatRelativeTime(dev.lastSeenAt) });
    // Detalhes técnicos só no popover.
    const transportLabel =
      dev.transport === 'websocket' ? 'WebSocket' : dev.transport === 'token' ? t('savedToken') : 'HTTP';
    setPopover(info, `${transportLabel} · ${dev.ip}`);
    info.append(nameEl, metaEl);

    const revokeBtn = document.createElement('button');
    revokeBtn.type = 'button';
    revokeBtn.className = 'ui-device-revoke';
    revokeBtn.innerHTML = UNLINK_ICON;
    revokeBtn.setAttribute('aria-label', t('revokeTitle', { name: dev.name }));
    setPopover(revokeBtn, t('revokeTitle', { name: dev.name }));
    this.armConfirm(
      revokeBtn,
      () => t('revokeConfirm', { name: dev.name }),
      () => t('revokeTitle', { name: dev.name }),
      () => void this.revokeDevice(dev.id),
    );

    card.append(icon, info, revokeBtn);
    return card;
  }

  /** Celular ou app: pelo nome ou pelo cliente (o app do Onda é feito em Flutter/Dart). */
  private isPhoneDevice(dev: ConnectedDevice): boolean {
    const text = `${dev.name} ${dev.userAgent ?? ''}`;
    return /android|iphone|ipad|ios|mobile|phone|celular|pixel|galaxy|dart|flutter/i.test(text);
  }

  private async refreshConnectedDevices(): Promise<void> {
    try {
      this.connectedDevices = await bridge.getConnectedDevices();
      this.renderConnectedDevices();
    } catch (err) {
      console.error('Failed to refresh connected devices', err);
    }
  }

  private async loadGeneralSettings(): Promise<void> {
    try {
      this.generalSettings = await bridge.getGeneralSettings();
      const loc = normalizeLocale(this.generalSettings.language);
      this.generalSettings.language = loc;
      setLocale(loc);
      this.syncGeneralSwitches();
    } catch (err) {
      console.error('Failed to load general settings', err);
    }
  }

  private syncGeneralSwitches(): void {
    this.hideToTrayCheckbox.checked = this.generalSettings.hideToTrayOnClose;
    this.notifyTrackCheckbox.checked = this.generalSettings.notifyOnTrackChange;
    this.launchStartupCheckbox.checked = this.generalSettings.launchAtStartup;
    this.preventSleepCheckbox.checked = Boolean(this.generalSettings.preventSleep);
    this.languageSelect.value = normalizeLocale(this.generalSettings.language);
  }

  private async updateGeneralSetting<K extends keyof GeneralSettings>(
    key: K,
    value: GeneralSettings[K],
  ): Promise<void> {
    this.generalSettings = {
      ...this.generalSettings,
      [key]: value,
    };
    try {
      this.generalSettings = await bridge.setGeneralSettings(this.generalSettings);
      this.syncGeneralSwitches();
    } catch (err) {
      console.error('Failed to save general settings', err);
    }
  }

  private async loadAppearanceSettings(): Promise<void> {
    try {
      this.appearanceSettings = await bridge.getAppearanceSettings();
      const pct = Math.round(this.appearanceSettings.pageZoom * 100);
      this.pageZoomSlider.value = String(pct);
      this.pageZoomValueEl.textContent = `${pct}%`;
      this.headerProviderIconOnlyCheckbox.checked = Boolean(
        this.appearanceSettings.headerProviderIconOnly,
      );
      this.render();
    } catch (err) {
      console.error('Failed to load appearance settings', err);
    }
  }

  private async updatePageZoom(zoom: number): Promise<void> {
    this.appearanceSettings = {
      ...this.appearanceSettings,
      pageZoom: zoom,
    };
    try {
      this.appearanceSettings = await bridge.setAppearanceSettings(this.appearanceSettings);
    } catch (err) {
      console.error('Failed to save appearance settings', err);
    }
  }

  private async updateAppearanceSetting<K extends keyof AppearanceSettings>(
    key: K,
    value: AppearanceSettings[K],
  ): Promise<void> {
    this.appearanceSettings = {
      ...this.appearanceSettings,
      [key]: value,
    };
    this.render();
    try {
      this.appearanceSettings = await bridge.setAppearanceSettings(this.appearanceSettings);
      this.headerProviderIconOnlyCheckbox.checked = Boolean(
        this.appearanceSettings.headerProviderIconOnly,
      );
      this.render();
    } catch (err) {
      console.error('Failed to save appearance settings', err);
    }
  }

  private async refreshWebviewState(isStartup = false): Promise<void> {
    try {
      this.webviewState = await bridge.getWebviewState();
      if (isStartup && !this.startupAutoOpened && this.webviewState.defaultProvider) {
        this.startupAutoOpened = true;
        const target = this.webviewState.defaultProvider;
        const info = this.webviewState.providers.find((p) => p.id === target);
        if (info) {
          await this.openProvider(info);
          return;
        }
      }
      this.isLoadingView = false;
      this.render();
    } catch (err) {
      console.error('Failed to get webview state', err);
      this.isLoadingView = false;
      this.render();
    }
  }

  private async setCustomViewOpen(open: boolean): Promise<void> {
    // Uma tela de cada vez: Modo Imersivo e Estatísticas não ficam abertos juntos.
    if (open && this.dashboardOpen) await this.setDashboardOpen(false);
    this.customViewOpen = open;
    this.headerActions.render();
    this.immersiveCornerActions.classList.toggle('is-open', open);
    this.immersiveMediaBar.classList.toggle('is-open', open);
    this.root.classList.toggle('is-custom-view', open);
    document.body.classList.toggle('custom-view-active', open);
    if (open) {
      this.showImmersiveFullscreenBtn();
    } else {
      this.clearImmersiveFsIdleTimer();
      this.immersiveCornerActions.classList.remove('is-idle-hidden');
      this.immersiveMediaBar.classList.remove('is-idle-hidden');
      this.setSceneTuneOpen(false);
      if (this.immersiveFullscreen) {
        void this.setImmersiveFullscreen(false);
      }
    }
    this.onCustomViewChange?.(open);
    this.renderImmersiveControls();
    await this.syncWebviewOcclusion();
    this.render();
  }

  private isWebviewOccluded(): boolean {
    return (
      this.settingsOpen ||
      this.customViewOpen ||
      this.onboardingOpen ||
      this.dashboardOpen ||
      this.commandPalette.isOpen ||
      this.pluginInstallDialog.isOpen ||
      this.headerActions.isMenuOpen
    );
  }

  private setDashboardMenuOpen(open: boolean): void {
    this.dashboardMenuOpen = open;
    this.dashboardMenuEl.classList.toggle('is-open', open);
  }

  private setDashboardConfirmOpen(open: boolean): void {
    this.dashboardConfirmOpen = open;
    this.dashboardConfirmBackdrop.classList.toggle('is-open', open);
  }

  private startDashboardAutoRefresh(): void {
    this.stopDashboardAutoRefresh();
    this.dashboardRefreshTimer = window.setInterval(() => {
      if (!this.dashboardOpen || this.dashboardConfirmOpen) return;
      if (document.activeElement?.classList.contains('ui-dashboard-search-input')) return;
      void this.loadTelemetryDashboard();
    }, 30_000);
  }

  private stopDashboardAutoRefresh(): void {
    if (this.dashboardRefreshTimer !== null) {
      window.clearInterval(this.dashboardRefreshTimer);
      this.dashboardRefreshTimer = null;
    }
  }

  private async setDashboardOpen(open: boolean): Promise<void> {
    // Uma tela de cada vez: Modo Imersivo e Estatísticas não ficam abertos juntos.
    if (open && this.customViewOpen) await this.setCustomViewOpen(false);
    this.dashboardOpen = open;
    this.dashboardViewEl.classList.toggle('is-open', open);
    this.headerActions.render();
    if (open) {
      if (this.settingsOpen) {
        this.settingsOpen = false;
        this.settingsBackdrop.classList.remove('is-open');
        this.settingsBtn.classList.remove('is-active');
      }
      void this.loadTelemetryDashboard();
      this.startDashboardAutoRefresh();
    } else {
      this.stopDashboardAutoRefresh();
      this.setDashboardMenuOpen(false);
      this.setDashboardConfirmOpen(false);
    }
    await this.syncWebviewOcclusion();
  }

  private async syncWebviewOcclusion(): Promise<void> {
    const seq = ++this.occlusionSeq;
    const occluded = this.isWebviewOccluded();
    // O player é uma janela nativa acima da interface e precisa ser escondido; uma foto dele
    // fica no lugar para o fundo não parecer vazio.
    const wantsStill = occluded && !this.customViewOpen && !this.onboardingOpen;
    if (wantsStill && this.providerStill.hidden) {
      const still = await bridge.captureProviderStill().catch(() => null);
      if (seq !== this.occlusionSeq) return;
      if (still) {
        this.providerStill.src = still;
        await this.providerStill.decode().catch(() => undefined);
        if (seq !== this.occlusionSeq) return;
        this.providerStill.hidden = false;
      }
    }
    await bridge.setWebviewOccluded(occluded);
    if (seq === this.occlusionSeq && !wantsStill) {
      this.providerStill.hidden = true;
      this.providerStill.removeAttribute('src');
    }
  }

  private async handleDetachVisualizer(): Promise<void> {
    try {
      await bridge.openDetachedVisualizer();
      await this.setCustomViewOpen(false);
      if (this.webviewState.activeProvider) {
        this.webviewState = await bridge.setWebviewViewMode(
          this.webviewState.activeProvider,
          'webview',
        );
        this.render();
      }
    } catch (err) {
      console.error('Failed to open detached visualizer', err);
    }
  }

  private showImmersiveFullscreenBtn(): void {
    this.immersiveCornerActions.classList.remove('is-idle-hidden');
    this.immersiveMediaBar.classList.remove('is-idle-hidden');
    this.scheduleHideImmersiveFsBtn(3000);
  }

  private scheduleHideImmersiveFsBtn(delayMs: number): void {
    this.clearImmersiveFsIdleTimer();
    if (
      this.sceneTuneOpen ||
      this.sceneTuneHovered ||
      this.immersiveCornerHovered ||
      this.immersiveMediaHovered
    ) {
      this.immersiveCornerActions.classList.remove('is-idle-hidden');
      this.immersiveMediaBar.classList.remove('is-idle-hidden');
      return;
    }
    this.immersiveFsIdleTimer = window.setTimeout(() => {
      this.immersiveFsIdleTimer = null;
      if (
        this.customViewOpen &&
        !this.sceneTuneOpen &&
        !this.sceneTuneHovered &&
        !this.immersiveCornerHovered &&
        !this.immersiveMediaHovered
      ) {
        this.immersiveCornerActions.classList.add('is-idle-hidden');
        this.immersiveMediaBar.classList.add('is-idle-hidden');
      }
    }, delayMs);
  }

  private clearImmersiveFsIdleTimer(): void {
    if (this.immersiveFsIdleTimer !== null) {
      window.clearTimeout(this.immersiveFsIdleTimer);
      this.immersiveFsIdleTimer = null;
    }
  }

  private updateFullscreenButtonState(): void {
    const label = this.immersiveFullscreen ? t('exitFullscreen') : t('enterFullscreen');
    this.customViewFullscreenBtn.innerHTML = this.immersiveFullscreen
      ? FULLSCREEN_EXIT_ICON
      : FULLSCREEN_ENTER_ICON;
    this.customViewFullscreenBtn.classList.toggle('is-active', this.immersiveFullscreen);
    setPopover(this.customViewFullscreenBtn, label);
    this.customViewFullscreenBtn.setAttribute('aria-label', label);
  }

  private syncImmersiveFullscreenState(): void {
    this.root.classList.toggle('is-immersive-fullscreen', this.immersiveFullscreen);
    document.body.classList.toggle('is-immersive-fullscreen', this.immersiveFullscreen);
    this.updateFullscreenButtonState();
    if (this.immersiveFullscreen && this.customViewOpen) {
      this.showImmersiveFullscreenBtn();
    }
  }

  private async setImmersiveFullscreen(fullscreen: boolean): Promise<void> {
    this.immersiveFullscreen = fullscreen;
    this.syncImmersiveFullscreenState();

    try {
      if (isTauriEnvironment()) {
        await getCurrentWindow().setFullscreen(fullscreen);
      } else if (fullscreen) {
        await document.documentElement.requestFullscreen?.();
      } else if (document.fullscreenElement) {
        await document.exitFullscreen?.();
      }
    } catch (err) {
      console.error('Failed to toggle fullscreen', err);
    }
  }

  private isTunableScene(sceneId?: string | null): boolean {
    return sceneId === 'vortex-3d' || sceneId === 'galaxy-3d';
  }

  private setSceneTuneOpen(open: boolean): void {
    this.sceneTuneOpen = open;
    this.sceneTuneBtn.classList.toggle('is-active', open);
    this.syncSceneTunePanelVisibility();
    if (open) {
      this.clearImmersiveFsIdleTimer();
      this.immersiveCornerActions.classList.remove('is-idle-hidden');
      this.immersiveMediaBar.classList.remove('is-idle-hidden');
      this.renderSceneTunePanel(true);
    } else if (this.customViewOpen) {
      this.showImmersiveFullscreenBtn();
    }
  }

  private syncSceneTunePanelVisibility(): void {
    const activeSceneId = this.latestStoreState?.snapshot?.scene.sceneId;
    const tunable = this.isTunableScene(activeSceneId);
    this.sceneTuneBtn.style.display = tunable ? 'inline-flex' : 'none';
    const visible = this.customViewOpen && this.sceneTuneOpen && tunable;
    this.sceneTunePanel.classList.toggle('is-open', visible);
  }

  private getActiveSceneManifest(): SceneManifest | null {
    const scenes = this.latestStoreState?.catalog ?? [];
    const activeSceneId = this.latestStoreState?.snapshot?.scene.sceneId;
    return scenes.find((s) => s.id === activeSceneId) ?? null;
  }

  private buildCurrentSceneParams(manifest: SceneManifest): Record<string, SceneParamValue> {
    const snapshotParams = this.latestStoreState?.snapshot?.scene.params ?? {};
    const merged: Record<string, SceneParamValue> = {};
    for (const p of manifest.paramsSchema) {
      merged[p.key] =
        this.localSceneParams[p.key] ?? snapshotParams[p.key] ?? p.default;
    }
    return merged;
  }

  private applyLocalSceneParam(key: string, value: SceneParamValue): void {
    this.localSceneParams[key] = value;
    const snap = this.latestStoreState?.snapshot;
    if (snap) {
      const nextSnap: PlayerSnapshot = {
        ...snap,
        scene: {
          ...snap.scene,
          params: {
            ...snap.scene.params,
            ...this.localSceneParams,
            [key]: value,
          },
        },
      };
      this.onPreviewSceneState?.(nextSnap);
    }
    void bridge.sendCommand({ type: 'scene.setParam', key, value });
  }

  private async copySceneTuneParams(): Promise<void> {
    const manifest = this.getActiveSceneManifest();
    if (!manifest) return;
    const payload = JSON.stringify(this.buildCurrentSceneParams(manifest), null, 2);
    try {
      await navigator.clipboard.writeText(payload);
      this.sceneTuneCopyBtn.textContent = t('copiedToken');
      window.setTimeout(() => {
        this.sceneTuneCopyBtn.textContent = t('sceneTuneCopy');
      }, 1800);
    } catch (err) {
      console.error('Failed to copy scene params', err);
    }
  }

  private resetSceneTuneParams(): void {
    const manifest = this.getActiveSceneManifest();
    if (!manifest) return;
    this.localSceneParams = {};
    for (const param of manifest.paramsSchema) {
      this.applyLocalSceneParam(param.key, param.default);
    }
    this.renderSceneTunePanel(true);
  }

  private renderSceneTunePanel(forceRebuild = false): void {
    this.syncSceneTunePanelVisibility();
    const manifest = this.getActiveSceneManifest();
    if (!manifest || !this.isTunableScene(manifest.id)) return;

    if (!forceRebuild && this.sceneTuneRenderedId === manifest.id) {
      return;
    }

    if (this.sceneTuneRenderedId !== manifest.id) {
      this.localSceneParams = {};
    }
    this.sceneTuneRenderedId = manifest.id;
    this.sceneTuneTitleEl.textContent = `${sceneName(manifest)} · ${t('sceneTune')}`;
    this.sceneTuneBodyEl.innerHTML = '';

    const values = this.buildCurrentSceneParams(manifest);

    for (const param of manifest.paramsSchema) {
      const field = document.createElement('div');
      field.className = 'ui-scene-tune-field';
      const val = values[param.key] ?? param.default;

      if (param.type === 'range') {
        const min = param.min ?? 0;
        const max = param.max ?? 1;
        const step = param.step ?? 0.05;
        const decimals = step < 0.01 ? 3 : step < 1 ? 2 : 0;

        const row = document.createElement('div');
        row.className = 'ui-scene-tune-label-row';
        const lbl = document.createElement('span');
        lbl.textContent = sceneParamLabel(param);
        const valSpan = document.createElement('span');
        valSpan.className = 'ui-scene-tune-val';
        valSpan.textContent = Number(val).toFixed(decimals);
        row.append(lbl, valSpan);

        const input = document.createElement('input');
        input.type = 'range';
        input.className = 'ui-scene-tune-slider';
        input.min = String(min);
        input.max = String(max);
        input.step = String(step);
        input.value = String(val);
        input.addEventListener('input', () => {
          const num = Number(input.value);
          valSpan.textContent = num.toFixed(decimals);
          this.applyLocalSceneParam(param.key, num);
        });

        field.append(row, input);
      } else if (param.type === 'select') {
        const lbl = document.createElement('span');
        lbl.className = 'ui-scene-tune-label';
        lbl.textContent = sceneParamLabel(param);

        const select = document.createElement('select');
        select.className = 'ui-scene-tune-select';
        for (const opt of param.options ?? []) {
          const o = document.createElement('option');
          o.value = opt.value;
          o.textContent = sceneOptionLabel(opt);
          select.appendChild(o);
        }
        select.value = String(val);
        select.addEventListener('change', () => {
          this.applyLocalSceneParam(param.key, select.value);
        });

        field.append(lbl, select);
      } else if (param.type === 'boolean') {
        const toggleRow = document.createElement('label');
        toggleRow.className = 'ui-scene-tune-toggle-row';
        const lbl = document.createElement('span');
        lbl.textContent = sceneParamLabel(param);

        const sw = document.createElement('span');
        sw.className = 'ui-switch';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = Boolean(val);
        cb.addEventListener('change', () => {
          this.applyLocalSceneParam(param.key, cb.checked);
        });
        const slider = document.createElement('span');
        slider.className = 'ui-switch-slider';
        sw.append(cb, slider);

        toggleRow.append(lbl, sw);
        field.append(toggleRow);
      }

      this.sceneTuneBodyEl.appendChild(field);
    }
  }

  private renderImmersiveControls(): void {
    const scenes = this.latestStoreState?.catalog ?? [];
    const activeSceneId = this.latestStoreState?.snapshot?.scene.sceneId ?? '';

    this.customViewSceneSelect.replaceChildren();
    for (const scene of scenes) {
      const opt = document.createElement('option');
      opt.value = scene.id;
      opt.textContent = sceneName(scene);
      this.customViewSceneSelect.appendChild(opt);
    }
    if (activeSceneId) {
      this.customViewSceneSelect.value = activeSceneId;
    }

    this.renderSceneTunePanel(false);
    this.syncImmersiveMediaBar();
  }

  private syncImmersiveMediaBar(): void {
    const snapshot = this.latestStoreState?.snapshot;
    const isPlaying = snapshot?.playback.status === 'playing';
    this.immersivePlayBtn.innerHTML = isPlaying ? IMMERSIVE_PAUSE_ICON : IMMERSIVE_PLAY_ICON;

    if (!this.immersiveVolumeDragging && snapshot) {
      const vol = Math.max(0, Math.min(1, snapshot.playback.volume ?? 0.8));
      if (vol > 0) {
        this.lastNonZeroVolume = vol;
      }
      this.immersiveVolumeSlider.value = String(Math.round(vol * 100));
      this.immersiveMuteBtn.innerHTML = vol <= 0 ? IMMERSIVE_MUTE_ICON : IMMERSIVE_VOL_ICON;
    }
  }

  private async setSettingsOpen(open: boolean): Promise<void> {
    this.settingsOpen = open;
    this.settingsBackdrop.classList.toggle('is-open', open);
    this.settingsBtn.classList.toggle('is-active', open);
    this.headerActions.render();
    if (open && this.dashboardOpen) {
      this.dashboardOpen = false;
      this.stopDashboardAutoRefresh();
      this.dashboardViewEl.classList.remove('is-open');
      this.headerActions.render();
    }
    await this.syncWebviewOcclusion();
    this.syncDevicesAutoRefresh();
    if (open) {
      void this.loadAudioOutputDevices();
      void this.refreshMcpInfo();
      if (this.activeSettingsTab === 'companion') {
        void this.loadIntegrationData();
      } else if (this.activeSettingsTab === 'plugins') {
        void this.loadPluginsList();
      }
    }
    this.render();
  }

  private async updateDefaultProvider(
    provider: ProviderId | null,
    openImmediately = false,
  ): Promise<void> {
    try {
      this.webviewState = await bridge.setDefaultProvider(provider);
      this.render();
      if (openImmediately && provider) {
        const info = this.webviewState.providers.find((p) => p.id === provider);
        if (info) {
          await this.setSettingsOpen(false);
          await this.openProvider(info);
        }
      }
    } catch (err) {
      console.error('Failed to set default provider', err);
    }
  }

  private async showProviderPicker(): Promise<void> {
    try {
      if (this.dashboardOpen) {
        this.dashboardOpen = false;
        this.stopDashboardAutoRefresh();
        this.dashboardViewEl.classList.remove('is-open');
        this.headerActions.render();
        await this.syncWebviewOcclusion();
      }
      if (this.customViewOpen) {
        this.customViewOpen = false;
        this.clearImmersiveFsIdleTimer();
        this.headerActions.render();
        this.immersiveCornerActions.classList.remove('is-open', 'is-idle-hidden');
        this.immersiveMediaBar.classList.remove('is-open', 'is-idle-hidden');
        this.root.classList.remove('is-custom-view');
        document.body.classList.remove('custom-view-active');
        this.onCustomViewChange?.(false);
        await this.syncWebviewOcclusion();
      }
      this.activeLoadingProviderName = null;
      this.webviewState = await bridge.setWebviewViewMode(null, 'custom');
      this.render();
    } catch (err) {
      console.error('Failed to return to provider picker', err);
    }
  }

  private async openProvider(info: WebProviderInfo): Promise<void> {
    if (this.dashboardOpen) {
      this.dashboardOpen = false;
      this.stopDashboardAutoRefresh();
      this.dashboardViewEl.classList.remove('is-open');
      this.headerActions.render();
      await this.syncWebviewOcclusion();
    }
    if (this.customViewOpen) {
      this.customViewOpen = false;
      this.clearImmersiveFsIdleTimer();
      this.headerActions.render();
      this.immersiveCornerActions.classList.remove('is-open', 'is-idle-hidden');
      this.immersiveMediaBar.classList.remove('is-open', 'is-idle-hidden');
      this.root.classList.remove('is-custom-view');
      document.body.classList.remove('custom-view-active');
      this.onCustomViewChange?.(false);
      await this.syncWebviewOcclusion();
    }
    this.isLoadingView = true;
    this.activeLoadingProviderName = info.name;
    this.loadingTextEl.textContent = t('loadingProvider', { name: info.name });
    this.render();

    await bridge.sendCommand({
      type: 'provider.select',
      provider: info.id,
    });

    try {
      this.webviewState = await bridge.setWebviewViewMode(info.id, 'webview');
      await this.syncWebviewOcclusion();
      this.isLoadingView = false;
      this.render();
    } catch (err) {
      console.error('Failed to open provider webview', err);
      this.isLoadingView = false;
      this.render();
    }
  }

  private async handleLoginClosed(provider: ProviderId): Promise<void> {
    await this.refreshWebviewState();
    const info = this.webviewState.providers.find((p) => p.id === provider);
    if (info?.hasSession) {
      await bridge.sendCommand({ type: 'provider.select', provider });
      this.webviewState = await bridge.setWebviewViewMode(provider, 'webview');
      this.render();
    }
  }

  private render(): void {
    const isWebviewVisible =
      this.webviewState.viewMode === 'webview' && this.webviewState.activeProvider !== null;

    const showLoading = !this.customViewOpen && (this.isLoadingView || isWebviewVisible);
    const showPicker = !this.customViewOpen && !this.isLoadingView && !isWebviewVisible;
    this.loadingScreen.style.display = showLoading ? 'flex' : 'none';
    this.pickerContainer.style.display = showPicker ? 'flex' : 'none';
    this.waveBg.setActive(showPicker);
    this.defaultProviderSelect.value = this.webviewState.defaultProvider ?? '';

    if (isWebviewVisible && this.webviewState.activeProvider) {
      const activeInfo = this.webviewState.providers.find(
        (p) => p.id === this.webviewState.activeProvider,
      );
      const brand = PROVIDER_BRANDS[this.webviewState.activeProvider];
      if (activeInfo && brand) {
        const iconOnly = Boolean(this.appearanceSettings.headerProviderIconOnly);
        this.activeBadgeEl.style.display = 'inline-flex';
        this.activeBadgeEl.classList.toggle('is-icon-only', iconOnly);
        this.activeBadgeEl.style.setProperty('--provider-accent', brand.accent);
        setPopover(this.activeBadgeEl, t('switchProviderWith', { name: activeInfo.name }));
        this.activeBadgeEl.innerHTML = iconOnly
          ? `<span class="ui-active-provider-icon">${brand.iconSvg}</span><span class="ui-active-provider-switch">${SWITCH_ICON}</span>`
          : `<span class="ui-active-provider-icon">${brand.iconSvg}</span><span>${activeInfo.name}</span><span class="ui-active-provider-switch">${SWITCH_ICON}</span>`;
      }
    } else {
      this.activeBadgeEl.style.display = 'none';
    }

    this.renderCards();
  }

  private renderCards(): void {
    this.cardsGridEl.innerHTML = '';

    const connected = this.webviewState.providers
      .filter((p) => p.hasSession)
      .sort((a, b) => {
        const aScore =
          (this.webviewState.activeProvider === a.id ? 2 : 0) +
          (this.webviewState.defaultProvider === a.id ? 1 : 0);
        const bScore =
          (this.webviewState.activeProvider === b.id ? 2 : 0) +
          (this.webviewState.defaultProvider === b.id ? 1 : 0);
        return bScore - aScore;
      });
    const others = this.webviewState.providers.filter((p) => !p.hasSession);

    const getBrand = (p: WebProviderInfo): ProviderBrandMeta =>
      PROVIDER_BRANDS[p.id] ?? {
        accent: '#7c5cff',
        accentSoft: 'rgba(124, 92, 255, 0.16)',
        subtitle: p.url,
        iconSvg: '',
      };

    if (connected.length > 0) {
      const connectedSection = document.createElement('section');
      connectedSection.className = 'ui-picker-section';

      const sectionHeader = document.createElement('div');
      sectionHeader.className = 'ui-picker-section-header';
      const label = document.createElement('span');
      label.className = 'ui-picker-section-label';
      label.textContent =
        connected.length === 1
          ? t('connectedProviderSingular')
          : t('connectedProviderPlural');
      const countEl = document.createElement('span');
      countEl.className = 'ui-picker-section-count';
      countEl.textContent =
        connected.length === 1
          ? t('oneSavedSession')
          : t('nSavedSessions', { count: connected.length });
      sectionHeader.append(label, countEl);
      connectedSection.appendChild(sectionHeader);

      const featuredGrid = document.createElement('div');
      featuredGrid.className = 'ui-provider-cards-grid';

      for (const p of connected) {
        const brand = getBrand(p);
        const isDefault = this.webviewState.defaultProvider === p.id;

        const card = document.createElement('div');
        card.className = `ui-connected-card${isDefault ? ' is-default' : ''}`;
        card.style.setProperty('--provider-accent', brand.accent);
        card.style.setProperty('--provider-accent-soft', brand.accentSoft);

        const topRow = document.createElement('div');
        topRow.className = 'ui-card-top';

        const identity = document.createElement('div');
        identity.className = 'ui-card-identity';

        const iconWrap = document.createElement('div');
        iconWrap.className = 'ui-mini-card-icon';
        iconWrap.innerHTML = brand.iconSvg;

        const nameEl = document.createElement('span');
        nameEl.className = 'ui-card-name';
        nameEl.textContent = p.name;

        identity.append(iconWrap, nameEl);

        const badges = document.createElement('div');
        badges.className = 'ui-card-badges';

        const connectedBadge = document.createElement('span');
        connectedBadge.className = 'ui-mini-card-badge is-connected';
        connectedBadge.innerHTML = `<span class="ui-status-dot"></span>${t('connectedBadge')}`;
        badges.appendChild(connectedBadge);

        if (isDefault) {
          const defaultPill = document.createElement('button');
          defaultPill.type = 'button';
          defaultPill.className = 'ui-default-pill is-default';
          defaultPill.innerHTML = `${STAR_FILLED_ICON}<span>${t('defaultBadge')}</span>`;
          setPopover(defaultPill, t('removeDefaultTooltip'));
          defaultPill.addEventListener('click', (e) => {
            e.stopPropagation();
            void this.updateDefaultProvider(null, false);
          });
          badges.appendChild(defaultPill);
        }

        topRow.append(identity, badges);

        const actions = document.createElement('div');
        actions.className = 'ui-card-actions';

        const playBtn = document.createElement('button');
        playBtn.type = 'button';
        playBtn.className = `ui-card-play-btn${isDefault ? ' is-primary' : ''}`;
        playBtn.innerHTML = isDefault
          ? `<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg><span>${t('openPlayer')}</span>`
          : `<span>${t('openPlayer')}</span>`;
        playBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          void this.openProvider(p);
        });

        actions.appendChild(playBtn);

        if (!isDefault) {
          const defaultBtn = document.createElement('button');
          defaultBtn.type = 'button';
          defaultBtn.className = 'ui-default-star-square-btn';
          defaultBtn.innerHTML = STAR_ICON;
          setPopover(defaultBtn, t('setDefaultTooltip', { name: p.name }));
          defaultBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            void this.updateDefaultProvider(p.id, false);
          });
          actions.appendChild(defaultBtn);
        }

        const logoutBtn = document.createElement('button');
        logoutBtn.type = 'button';
        logoutBtn.className = 'ui-card-signout-btn';
        logoutBtn.textContent = t('signOut');
        setPopover(logoutBtn, t('disconnectTooltip', { name: p.name }));
        logoutBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          void bridge.clearProviderSession(p.id).then((next) => {
            this.webviewState = next;
            this.render();
          });
        });

        actions.appendChild(logoutBtn);
        card.append(topRow, actions);
        card.addEventListener('click', () => {
          void this.openProvider(p);
        });
        featuredGrid.appendChild(card);
      }

      connectedSection.appendChild(featuredGrid);
      this.cardsGridEl.appendChild(connectedSection);
    }

    if (others.length > 0) {
      const othersSection = document.createElement('section');
      othersSection.className = 'ui-picker-section';

      const sectionHeader = document.createElement('div');
      sectionHeader.className = 'ui-picker-section-header';
      const label = document.createElement('span');
      label.className = 'ui-picker-section-label';
      label.textContent =
        connected.length > 0 ? t('otherProviders') : t('availableProviders');
      const countEl = document.createElement('span');
      countEl.className = 'ui-picker-section-count';
      countEl.textContent =
        others.length === 1
          ? t('oneServiceAvailable')
          : t('nServicesAvailable', { count: others.length });
      sectionHeader.append(label, countEl);

      const grid = document.createElement('div');
      grid.className = 'ui-provider-cards-grid';

      for (const p of others) {
        const brand = getBrand(p);
        const isDefault = this.webviewState.defaultProvider === p.id;

        const card = document.createElement('div');
        card.className = 'ui-provider-mini-card';
        card.style.setProperty('--provider-accent', brand.accent);
        card.style.setProperty('--provider-accent-soft', brand.accentSoft);
        if (this.webviewState.activeProvider === p.id) {
          card.classList.add('is-selected');
        }

        const topRow = document.createElement('div');
        topRow.className = 'ui-card-top';

        const identity = document.createElement('div');
        identity.className = 'ui-card-identity';

        const iconWrap = document.createElement('div');
        iconWrap.className = 'ui-mini-card-icon';
        iconWrap.innerHTML = brand.iconSvg;

        const nameEl = document.createElement('span');
        nameEl.className = 'ui-card-name';
        nameEl.textContent = p.name;

        identity.append(iconWrap, nameEl);

        const badges = document.createElement('div');
        badges.className = 'ui-card-badges';

        const statusBadge = document.createElement('span');
        statusBadge.className = 'ui-mini-card-badge';
        statusBadge.textContent = t('notConnectedBadge');
        badges.appendChild(statusBadge);

        topRow.append(identity, badges);

        const actions = document.createElement('div');
        actions.className = 'ui-card-actions';

        const primaryBtn = document.createElement('button');
        primaryBtn.type = 'button';
        primaryBtn.className = 'ui-card-play-btn';
        primaryBtn.textContent = t('openPlayer');
        primaryBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          void this.openProvider(p);
        });

        const defaultBtn = document.createElement('button');
        defaultBtn.type = 'button';
        defaultBtn.className = `ui-default-star-square-btn ${isDefault ? 'is-default' : ''}`;
        defaultBtn.innerHTML = isDefault ? STAR_FILLED_ICON : STAR_ICON;
        setPopover(
          defaultBtn,
          isDefault ? t('removeDefaultTooltip') : t('setDefaultTooltip', { name: p.name }),
        );
        defaultBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          void this.updateDefaultProvider(isDefault ? null : p.id, false);
        });

        actions.append(primaryBtn, defaultBtn);

        card.addEventListener('click', () => {
          void this.openProvider(p);
        });

        card.append(topRow, actions);
        grid.appendChild(card);
      }

      othersSection.append(sectionHeader, grid);
      this.cardsGridEl.appendChild(othersSection);
    }
  }

  setOnPluginsChanged(cb: () => Promise<void>): void {
    this.onPluginsChanged = cb;
  }

  /** Abas dentro de uma aba de configurações: mostra um painel por vez. */
  private createSubtabs(tabs: Array<{ labelKey: TranslationKey; pane: HTMLElement }>): {
    bar: HTMLElement;
    select: (index: number) => void;
    setCount: (index: number, count: number) => void;
  } {
    const bar = document.createElement('div');
    bar.className = 'ui-settings-subtabs';
    bar.setAttribute('role', 'tablist');
    const buttons = tabs.map((tab, index) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ui-settings-subtab';
      btn.setAttribute('role', 'tab');
      const label = document.createElement('span');
      const count = document.createElement('span');
      count.className = 'ui-settings-subtab-count';
      count.hidden = true;
      this.bindTranslation(() => {
        label.textContent = t(tab.labelKey);
      });
      btn.append(label, count);
      btn.addEventListener('click', () => select(index));
      bar.appendChild(btn);
      return btn;
    });
    const select = (active: number): void => {
      tabs.forEach((tab, index) => {
        const on = index === active;
        buttons[index].classList.toggle('is-active', on);
        buttons[index].setAttribute('aria-selected', String(on));
        tab.pane.hidden = !on;
      });
    };
    select(0);
    const setCount = (index: number, value: number): void => {
      const el = buttons[index]?.querySelector<HTMLElement>('.ui-settings-subtab-count');
      if (!el) return;
      el.textContent = String(value);
      el.hidden = value === 0;
    };
    return { bar, select, setCount };
  }

  /**
   * Ação que pede um segundo clique em até 4 s (ex.: trocar token, revogar acesso). O primeiro
   * clique mostra o aviso no popover.
   */
  private armConfirm(
    btn: HTMLElement,
    confirmText: () => string,
    idleText: () => string,
    run: () => void,
  ): void {
    let timer: number | null = null;
    const disarm = (): void => {
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
      btn.classList.remove('is-armed');
      setPopover(btn, idleText());
    };
    btn.addEventListener('click', () => {
      if (btn.classList.contains('is-armed')) {
        disarm();
        run();
        return;
      }
      btn.classList.add('is-armed');
      flashPopover(btn, confirmText());
      timer = window.setTimeout(disarm, 4000);
    });
    btn.addEventListener('blur', () => {
      if (btn.classList.contains('is-armed')) disarm();
    });
  }

  /** Trata, um de cada vez, os links onda:// que chegaram (inclusive os de antes da interface abrir). */
  private async handleDeepLinks(): Promise<void> {
    if (this.handlingDeepLinks) return;
    this.handlingDeepLinks = true;
    try {
      for (;;) {
        const links = await bridge.takePendingDeepLinks().catch(() => []);
        if (links.length === 0) break;
        for (const link of links) {
          if (link.kind === 'plugin-install') await this.pluginInstallDialog.run(link.manifestUrl);
        }
      }
    } finally {
      this.handlingDeepLinks = false;
    }
  }

  /** Ação de plugin: entra no menu "⋯" e na paleta; o usuário decide se fixa na barra. */
  addPluginAction(pluginId: string, pluginName: string, opts: PluginActionOptions): () => void {
    return this.actions.register({
      id: pluginActionId(pluginId, opts.id),
      title: opts.title,
      iconSvg: opts.iconSvg,
      group: 'plugins',
      source: pluginId,
      sourceLabel: pluginName,
      keywords: opts.keywords,
      isActive: opts.isActive,
      run: opts.onClick,
    });
  }

  /** Para um plugin avisar que o estado (`isActive`) de uma ação dele mudou. */
  refreshActions(): void {
    this.actions.notify();
  }

  addPluginOverlayWidget(pluginId: string, id: string, elementOrHtml: HTMLElement | string): () => void {
    const wrapper = document.createElement('div');
    wrapper.className = 'ui-plugin-widget-host';
    wrapper.dataset.pluginId = pluginId;
    wrapper.dataset.pluginWidgetId = id;
    if (typeof elementOrHtml === 'string') {
      wrapper.innerHTML = elementOrHtml;
    } else {
      wrapper.appendChild(elementOrHtml);
    }
    this.pluginWidgetsRoot.appendChild(wrapper);
    return () => {
      wrapper.remove();
    };
  }

  showToast(message: string, durationMs = 2800): void {
    const toast = document.createElement('div');
    toast.className = 'ui-toast-item';
    toast.textContent = message;
    this.toastContainer.appendChild(toast);
    window.setTimeout(() => {
      toast.classList.add('is-leaving');
      window.setTimeout(() => toast.remove(), 220);
    }, durationMs);
  }

  private async loadPluginsList(): Promise<void> {
    try {
      this.installedPlugins = await bridge.listPlugins();
      this.renderPluginsList();
    } catch (err) {
      console.error('Failed to list plugins', err);
    }
  }

  private async installPluginFromFolder(files: FileList): Promise<void> {
    try {
      const fileArr = Array.from(files);
      const manifestFile = fileArr.find(
        (f) => f.name === 'manifest.json' || f.webkitRelativePath.endsWith('/manifest.json'),
      );
      if (!manifestFile) {
        this.showToast(t('pluginInstallError'));
        return;
      }
      const manifestJson = await manifestFile.text();
      const manifest = JSON.parse(manifestJson) as PluginManifest;
      if (!manifest.id || !manifest.name || !manifest.version || !manifest.entry) {
        this.showToast(t('pluginInstallError'));
        return;
      }
      const entryFile = fileArr.find(
        (f) =>
          f.name === manifest.entry ||
          f.webkitRelativePath.endsWith(`/${manifest.entry}`),
      );
      if (!entryFile) {
        this.showToast(t('pluginInstallError'));
        return;
      }
      const entryCode = await entryFile.text();
      const installed = await bridge.installPlugin(manifestJson, entryCode);
      await this.loadPluginsList();
      await this.onPluginsChanged?.();
      this.showToast(t('pluginInstalledToast', { name: installed.manifest.name }));
    } catch (err) {
      console.error('Failed to install plugin from folder', err);
      this.showToast(t('pluginInstallError'));
    }
  }

  private async installSampleTestPlugin(): Promise<void> {
    try {
      const installed = await bridge.installPlugin(samplePluginManifestRaw, samplePluginEntryRaw);
      await this.loadPluginsList();
      await this.onPluginsChanged?.();
      this.showToast(t('pluginInstalledToast', { name: installed.manifest.name }));
    } catch (err) {
      console.error('Failed to install sample plugin', err);
      this.showToast(t('pluginInstallError'));
    }
  }

  private renderPluginsList(): void {
    this.pluginsListEl.replaceChildren();
    if (!Array.isArray(this.installedPlugins)) {
      this.installedPlugins = [];
    }
    if (this.installedPlugins.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'ui-plugins-empty';
      const emptyTitle = document.createElement('div');
      emptyTitle.className = 'ui-plugins-empty-title';
      emptyTitle.textContent = t('noPluginsTitle');
      const emptyDesc = document.createElement('div');
      emptyDesc.className = 'ui-plugins-empty-desc';
      emptyDesc.textContent = t('noPluginsDesc');
      empty.append(emptyTitle, emptyDesc);
      this.pluginsListEl.appendChild(empty);
      return;
    }

    for (const plugin of this.installedPlugins) {
      const card = document.createElement('div');
      card.className = plugin.enabled ? 'ui-plugin-card' : 'ui-plugin-card is-disabled';

      const top = document.createElement('div');
      top.className = 'ui-plugin-card-top';

      const mainCol = document.createElement('div');
      mainCol.className = 'ui-plugin-card-main';

      const iconBox = document.createElement('span');
      iconBox.className = 'ui-setting-row-icon ui-plugin-card-icon';
      iconBox.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19.439 7.85c-.049.322.059.648.289.878l1.568 1.568c.47.47.706 1.087.706 1.704s-.235 1.233-.706 1.704l-1.611 1.611a.98.98 0 0 1-.837.276c-.47-.07-.802-.48-.968-.925a2.501 2.501 0 1 0-3.214 3.214c.446.166.855.497.925.968a.979.979 0 0 1-.276.837l-1.61 1.61a2.404 2.404 0 0 1-1.705.707 2.402 2.402 0 0 1-1.704-.706l-1.568-1.568a1.026 1.026 0 0 0-.877-.29c-.493.074-.84.504-1.02.968a2.5 2.5 0 1 1-3.237-3.237c.464-.18.894-.527.967-1.02a1.026 1.026 0 0 0-.289-.877l-1.568-1.568A2.402 2.402 0 0 1 1.998 12c0-.617.236-1.234.706-1.704L4.23 8.77c.24-.24.581-.353.917-.303.515.077.877.528 1.073 1.01a2.5 2.5 0 1 0 3.259-3.259c-.482-.196-.933-.558-1.01-1.073-.05-.336.062-.676.303-.917l1.525-1.525A2.402 2.402 0 0 1 12 1.998c.617 0 1.234.236 1.704.706l1.568 1.568c.23.23.556.338.877.29.493-.074.84-.504 1.02-.968a2.5 2.5 0 1 1 3.237 3.237c-.464.18-.894.527-.967 1.02Z"/></svg>`;

      const infoCol = document.createElement('div');
      infoCol.className = 'ui-plugin-card-info';

      const titleRow = document.createElement('div');
      titleRow.className = 'ui-plugin-card-title-row';

      const nameEl = document.createElement('span');
      nameEl.className = 'ui-plugin-card-name';
      nameEl.textContent = plugin.manifest.name;

      const versionEl = document.createElement('span');
      versionEl.className = 'ui-plugin-card-version';
      versionEl.textContent = `v${plugin.manifest.version}`;

      titleRow.append(nameEl, versionEl);

      if (plugin.manifest.author) {
        const authorEl = document.createElement('span');
        authorEl.className = 'ui-plugin-card-author';
        authorEl.textContent = `· ${plugin.manifest.author}`;
        titleRow.appendChild(authorEl);
      }

      infoCol.appendChild(titleRow);

      if (plugin.manifest.description) {
        const descEl = document.createElement('p');
        descEl.className = 'ui-plugin-card-desc';
        descEl.textContent = plugin.manifest.description;
        infoCol.appendChild(descEl);
      }

      if (plugin.manifest.permissions && plugin.manifest.permissions.length > 0) {
        const permsWrap = document.createElement('div');
        permsWrap.className = 'ui-plugin-perms';
        for (const perm of plugin.manifest.permissions) {
          const tag = document.createElement('span');
          tag.className = 'ui-plugin-perm-tag';
          tag.textContent = perm;
          permsWrap.appendChild(tag);
        }
        infoCol.appendChild(permsWrap);
      }

      const actionsCol = document.createElement('div');
      actionsCol.className = 'ui-plugin-card-actions';

      const switchWrap = document.createElement('label');
      switchWrap.className = 'ui-switch';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = plugin.enabled;
      cb.addEventListener('change', () => {
        const nextEnabled = cb.checked;
        cb.disabled = true;
        void (async () => {
          try {
            const res = await bridge.setPluginEnabled(plugin.manifest.id, nextEnabled);
            this.installedPlugins = Array.isArray(res) ? res : await bridge.listPlugins();
          } catch (err) {
            console.error('Failed to toggle plugin enabled state', err);
            try {
              const fallback = await bridge.listPlugins();
              if (Array.isArray(fallback)) {
                this.installedPlugins = fallback;
              }
            } catch {
              // ignore fallback error
            }
          } finally {
            cb.disabled = false;
            this.renderPluginsList();
            await this.onPluginsChanged?.();
          }
        })();
      });
      const slider = document.createElement('span');
      slider.className = 'ui-switch-slider';
      switchWrap.append(cb, slider);

      const uninstallBtn = document.createElement('button');
      uninstallBtn.type = 'button';
      uninstallBtn.className = 'ui-plugin-uninstall-btn';
      uninstallBtn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`;
      // Só o ícone; o texto aparece no popover.
      setPopover(uninstallBtn, t('uninstall'));
      uninstallBtn.setAttribute('aria-label', `${t('uninstall')}: ${plugin.manifest.name}`);
      uninstallBtn.addEventListener('click', () => {
        uninstallBtn.disabled = true;
        void (async () => {
          try {
            const res = await bridge.uninstallPlugin(plugin.manifest.id);
            this.installedPlugins = Array.isArray(res) ? res : await bridge.listPlugins();
          } catch (err) {
            console.error('Failed to uninstall plugin', err);
            try {
              const fallback = await bridge.listPlugins();
              if (Array.isArray(fallback)) {
                this.installedPlugins = fallback;
              }
            } catch {
              // ignore fallback error
            }
          } finally {
            uninstallBtn.disabled = false;
            this.renderPluginsList();
            await this.onPluginsChanged?.();
          }
        })();
      });

      mainCol.append(iconBox, infoCol);
      actionsCol.append(switchWrap, uninstallBtn);
      top.append(mainCol, actionsCol);
      card.appendChild(top);
      this.pluginsListEl.appendChild(card);
    }
  }

  private formatDurationSummary(ms: number): string {
    const totalSeconds = Math.max(0, Math.floor(ms / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    if (hours > 0) return `${hours}h ${minutes}m`;
    if (minutes > 0) return `${minutes}m`;
    return `${seconds}s`;
  }

  private formatClockMs(ms: number): string {
    const totalSeconds = Math.max(0, Math.floor(ms / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  private getProviderDisplayName(slug: string): string {
    const map: Record<string, string> = {
      spotify: 'Spotify',
      youtube: 'YouTube',
      'youtube-music': 'YouTube Music',
      'apple-music': 'Apple Music',
      'amazon-music': 'Amazon Music',
      tidal: 'Tidal',
      deezer: 'Deezer',
      qobuz: 'Qobuz',
      soundcloud: 'SoundCloud',
      'os-media': 'Sistema',
      local: 'Local',
    };
    return map[slug] ?? slug;
  }

  private getArtistInitials(name: string): string {
    const connectors = new Set(['e', '&', 'and', 'x', 'feat', 'feat.', 'ft', 'ft.', 'vs', 'with', 'com']);
    const rawWords = name.trim().split(/\s+/).filter(Boolean);
    if (rawWords.length === 0) return '?';
    const significant = rawWords.filter((w) => !connectors.has(w.toLowerCase()));
    const words = significant.length > 0 ? significant : rawWords;
    if (words.length >= 2) {
      return `${words[0][0] ?? ''}${words[1][0] ?? ''}`.toUpperCase();
    }
    return words[0].slice(0, 2).toUpperCase();
  }

  private createDashboardSectionHeader(title: string, countText: string): HTMLDivElement {
    const header = document.createElement('div');
    header.className = 'ui-dashboard-section-header';
    const titleEl = document.createElement('h4');
    titleEl.className = 'ui-dashboard-section-title';
    titleEl.textContent = title;
    const countEl = document.createElement('span');
    countEl.className = 'ui-dashboard-section-count';
    countEl.textContent = countText;
    header.append(titleEl, countEl);
    return header;
  }

  private createDashboardBlock(
    title: string,
    cards: HTMLElement[],
    countText = '',
  ): HTMLElement {
    const block = document.createElement('section');
    block.className = 'ui-dashboard-block';
    const header = document.createElement('div');
    header.className = 'ui-dashboard-section-header';
    const titleEl = document.createElement('h3');
    titleEl.className = 'ui-dashboard-block-title';
    titleEl.textContent = title;
    header.appendChild(titleEl);
    if (countText) {
      const countEl = document.createElement('span');
      countEl.className = 'ui-dashboard-section-count';
      countEl.textContent = countText;
      header.appendChild(countEl);
    }
    const grid = document.createElement('div');
    grid.className = cards.length > 1 ? 'ui-dashboard-two-col' : 'ui-dashboard-one-col';
    grid.append(...cards);
    block.append(header, grid);
    return block;
  }

  private createDashboardTabbedCard(
    id: 'tracks' | 'artists',
    title: string,
    tabs: Array<{ label: string; panel: HTMLElement }>,
  ): HTMLElement {
    const card = document.createElement('div');
    card.className = 'ui-dashboard-section-card';
    const header = document.createElement('div');
    header.className = 'ui-dashboard-section-header';
    const titleEl = document.createElement('h4');
    titleEl.className = 'ui-dashboard-section-title';
    titleEl.textContent = title;
    const tabList = document.createElement('div');
    tabList.className = 'ui-dashboard-tabs';
    tabList.setAttribute('role', 'tablist');
    tabList.setAttribute('aria-label', title);
    const panels = document.createElement('div');
    panels.className = 'ui-dashboard-tab-panels';

    const select = (active: number): void => {
      this.dashboardTabs[id] = active;
      Array.from(tabList.children).forEach((btn, idx) => {
        btn.setAttribute('aria-selected', String(idx === active));
        (btn as HTMLButtonElement).tabIndex = idx === active ? 0 : -1;
      });
      tabs.forEach(({ panel }, idx) => panel.classList.toggle('is-inactive', idx !== active));
    };

    tabs.forEach(({ label, panel }, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ui-dashboard-tab';
      btn.id = `dashboard-tab-${id}-${idx}`;
      btn.textContent = label;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-controls', `dashboard-panel-${id}-${idx}`);
      btn.addEventListener('click', () => select(idx));
      btn.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        const step = event.key === 'ArrowRight' ? 1 : -1;
        const next = (idx + step + tabs.length) % tabs.length;
        select(next);
        (tabList.children[next] as HTMLButtonElement).focus();
      });
      tabList.appendChild(btn);

      panel.id = `dashboard-panel-${id}-${idx}`;
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-labelledby', btn.id);
      if (panel.childElementCount === 0) {
        const empty = document.createElement('p');
        empty.className = 'ui-dashboard-tab-empty';
        empty.textContent = t('dashboardTabEmpty');
        panel.appendChild(empty);
      }
      panels.appendChild(panel);
    });
    select(this.dashboardTabs[id]);
    header.append(titleEl, tabList);
    card.append(header, panels);
    return card;
  }

  private syncDashboardSourcePill(): void {
    const prov = this.dashboardProviderFilter;
    if (!prov) {
      this.dashboardSourcePillEl.style.display = 'none';
      this.dashboardSourcePillEl.replaceChildren();
      return;
    }
    this.dashboardSourcePillEl.style.display = 'inline-flex';
    this.dashboardSourcePillEl.replaceChildren();
    const dot = document.createElement('span');
    dot.className = 'ui-dashboard-source-dot';
    dot.style.background = sourceChartColor(prov);
    const label = document.createElement('span');
    label.textContent = this.getProviderDisplayName(prov);
    const close = document.createElement('span');
    close.className = 'ui-dashboard-source-pill-close';
    close.textContent = '×';
    setPopover(this.dashboardSourcePillEl, t('dashboardFilterSourceClear'));
    this.dashboardSourcePillEl.append(dot, label, close);
  }

  private async setDashboardProviderFilter(provider: string | null): Promise<void> {
    this.dashboardProviderFilter = provider;
    this.syncDashboardSourcePill();
    await this.loadTelemetryDashboard();
  }

  private async handleExportTelemetry(format: 'json' | 'csv'): Promise<void> {
    try {
      const content = await bridge.exportTelemetryData(
        format,
        this.dashboardPeriodDays,
        this.dashboardProviderFilter,
      );
      const mime = format === 'json' ? 'application/json' : 'text/csv;charset=utf-8';
      const blob = new Blob([content], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `onda-telemetry.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('Failed to export telemetry data', err);
    }
  }

  private formatDeltaInfo(
    current: number,
    prev: number | null,
  ): { text: string; tone: 'positive' | 'negative' | 'neutral' } | null {
    if (prev === null || prev <= 0) return null;
    const pct = Math.round(((current - prev) / prev) * 100);
    const text = `${pct >= 0 ? '+' : ''}${pct}% ${t('dashboardVsPrev')}`;
    if (pct === 0) return { text, tone: 'neutral' };
    return { text, tone: pct > 0 ? 'positive' : 'negative' };
  }

  private async loadTelemetryDashboard(): Promise<void> {
    try {
      this.syncDashboardSourcePill();
      const [data] = await Promise.all([
        bridge.getTelemetryDashboard(this.dashboardPeriodDays, this.dashboardProviderFilter),
        this.loadSavedInsights(),
        this.refreshMcpInfo(),
      ]);
      this.dashboardData = data;
      this.renderTelemetryDashboard();
    } catch (err) {
      console.error('Failed to load telemetry dashboard', err);
    }
  }

  private async loadSavedInsights(): Promise<void> {
    try {
      this.savedInsights = await bridge.getSavedInsights();
    } catch (err) {
      console.error('Failed to load saved insights', err);
    }
  }

  private async handleInsightsChanged(): Promise<void> {
    await this.loadSavedInsights();
    this.selectInsight(null);
  }

  /** `null` volta para o insight mais recente. */
  private selectInsight(id: number | null): void {
    this.selectedInsightId = id;
    this.insightExpanded = false;
    this.insightDeleteArmed = false;
    if (this.dashboardOpen) this.renderTelemetryDashboard();
  }

  private buildInsightPrompt(): string {
    const period =
      this.dashboardPeriodDays === 0
        ? t('insightPromptToday')
        : this.dashboardPeriodDays === 7
          ? t('insightPrompt7d')
          : t('insightPrompt30d');
    return t('insightPrompt', { period });
  }

  /** O texto vem de fora (IA via MCP): só cria nós de texto, nunca HTML. */
  private renderInsightText(container: HTMLElement, text: string): void {
    const appendInline = (parent: HTMLElement, line: string): void => {
      line.split(/\*\*(.+?)\*\*/g).forEach((part, idx) => {
        if (!part) return;
        if (idx % 2 === 1) {
          const strong = document.createElement('strong');
          strong.textContent = part;
          parent.appendChild(strong);
        } else {
          parent.appendChild(document.createTextNode(part));
        }
      });
    };
    let list: HTMLUListElement | null = null;
    for (const raw of text.split('\n')) {
      const line = raw.trim();
      if (!line) continue;
      const bullet = /^[-*•]\s+(.*)$/.exec(line);
      if (bullet) {
        if (!list) {
          list = document.createElement('ul');
          container.appendChild(list);
        }
        const item = document.createElement('li');
        appendInline(item, bullet[1]);
        list.appendChild(item);
        continue;
      }
      list = null;
      const paragraph = document.createElement('p');
      appendInline(paragraph, line.replace(/^#{1,6}\s+/, ''));
      container.appendChild(paragraph);
    }
  }

  private createInsightButton(
    label: string,
    onClick: () => void,
    extraClass = '',
    iconSvg = '',
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `ui-insight-btn ${extraClass}`.trim();
    btn.innerHTML = iconSvg;
    const labelEl = document.createElement('span');
    labelEl.textContent = label;
    btn.appendChild(labelEl);
    btn.addEventListener('click', onClick);
    return btn;
  }

  private createInsightCard(): HTMLElement {
    const mcpReady = Boolean(this.mcpInfo?.enabled);
    const foundIndex = this.savedInsights.findIndex((item) => item.id === this.selectedInsightId);
    const index = Math.max(0, foundIndex);
    const insight = this.savedInsights[index];

    const card = document.createElement('section');
    card.className = 'ui-dashboard-section-card ui-insight-card';

    const header = document.createElement('div');
    header.className = 'ui-dashboard-section-header';
    const title = document.createElement('h4');
    title.className = 'ui-dashboard-section-title';
    title.textContent = t('insightTitle');
    header.appendChild(title);
    card.appendChild(header);

    const actions = document.createElement('div');
    actions.className = 'ui-insight-actions';
    const primaryAction = mcpReady
      ? this.createInsightButton(
          t('insightCopyPrompt'),
          () => {
            navigator.clipboard
              .writeText(this.buildInsightPrompt())
              .then(() => this.showToast(t('insightCopiedToast')))
              .catch(() => this.showToast(t('insightCopyError')));
          },
          '',
          COPY_ICON,
        )
      : this.createInsightButton(t('insightOpenSettings'), () => {
          this.setActiveSettingsTab('assistentes');
          void this.setSettingsOpen(true);
        });

    if (!insight) {
      const lead = document.createElement('p');
      lead.className = 'ui-insight-lead';
      lead.textContent = t(mcpReady ? 'insightEmptyTitle' : 'insightMcpOffTitle');
      const desc = document.createElement('p');
      desc.className = 'ui-insight-desc';
      desc.textContent = t(mcpReady ? 'insightEmptyDesc' : 'insightMcpOffDesc');
      card.append(lead, desc);
      if (mcpReady) {
        const prompt = document.createElement('p');
        prompt.className = 'ui-insight-prompt';
        prompt.textContent = this.buildInsightPrompt();
        card.appendChild(prompt);
      }
      actions.appendChild(primaryAction);
      card.appendChild(actions);
      return card;
    }

    const badge = document.createElement('span');
    badge.className = 'ui-insight-badge';
    badge.textContent = t('insightBadge');
    const headerEnd = document.createElement('div');
    headerEnd.className = 'ui-insight-header-end';
    headerEnd.appendChild(badge);
    header.appendChild(headerEnd);

    const period =
      insight.days === 0
        ? t('dashboardKpiListenedSubToday')
        : insight.days === 7
          ? t('dashboardKpiListenedSub7d')
          : t('dashboardKpiListenedSub30d');
    const date = new Intl.DateTimeFormat(getLocale(), {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(insight.createdAtMs);
    const meta = document.createElement('p');
    meta.className = 'ui-insight-desc';
    meta.textContent = [
      period,
      insight.provider ? this.getProviderDisplayName(insight.provider) : null,
      date,
    ]
      .filter(Boolean)
      .join(' · ');

    const body = document.createElement('div');
    body.className = 'ui-insight-text';
    this.renderInsightText(body, insight.text);
    const collapsible = insight.text.length > 240 || insight.text.split('\n').length > 3;
    body.classList.toggle('is-collapsed', collapsible && !this.insightExpanded);
    card.append(meta, body);

    if (collapsible) {
      const toggle = this.createInsightButton(
        t(this.insightExpanded ? 'insightShowLess' : 'insightShowMore'),
        () => {
          this.insightExpanded = !this.insightExpanded;
          body.classList.toggle('is-collapsed', !this.insightExpanded);
          toggleLabel.textContent = t(
            this.insightExpanded ? 'insightShowLess' : 'insightShowMore',
          );
          toggle.setAttribute('aria-expanded', String(this.insightExpanded));
        },
        'is-primary',
      );
      const toggleLabel = toggle.lastElementChild as HTMLElement;
      toggle.setAttribute('aria-expanded', String(this.insightExpanded));
      actions.appendChild(toggle);
    }
    actions.appendChild(primaryAction);

    const deleteBtn = this.createInsightButton(
      t(this.insightDeleteArmed ? 'insightDeleteConfirm' : 'insightDelete'),
      () => {
        if (!this.insightDeleteArmed) {
          this.insightDeleteArmed = true;
          deleteLabel.textContent = t('insightDeleteConfirm');
          deleteBtn.classList.add('is-armed');
          return;
        }
        deleteBtn.disabled = true;
        void bridge
          .deleteSavedInsight(insight.id)
          .then(() => this.handleInsightsChanged())
          .catch((err) => {
            deleteBtn.disabled = false;
            console.error('Failed to delete insight', err);
          });
      },
      `is-delete ${this.insightDeleteArmed ? 'is-armed' : ''}`,
      TRASH_ICON,
    );
    const deleteLabel = deleteBtn.lastElementChild as HTMLElement;
    actions.appendChild(deleteBtn);

    if (this.savedInsights.length > 1) {
      const nav = document.createElement('div');
      nav.className = 'ui-insight-nav';
      const makeNav = (symbol: string, label: string, target: number): HTMLButtonElement => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ui-dashboard-icon-btn';
        btn.textContent = symbol;
        btn.setAttribute('aria-label', label);
        btn.disabled = target < 0 || target >= this.savedInsights.length;
        if (!btn.disabled) setPopover(btn, label);
        btn.addEventListener('click', () => this.selectInsight(this.savedInsights[target].id));
        return btn;
      };
      const position = document.createElement('span');
      position.className = 'ui-dashboard-section-count';
      position.textContent = `${index + 1} / ${this.savedInsights.length}`;
      nav.append(
        makeNav('‹', t('insightNewer'), index - 1),
        position,
        makeNav('›', t('insightOlder'), index + 1),
      );
      headerEnd.appendChild(nav);
    }
    actions.classList.add('has-divider');
    card.appendChild(actions);
    return card;
  }

  private renderTelemetryDashboard(): void {
    const data = this.dashboardData;
    this.dashboardBodyEl.replaceChildren();

    if (!data || data.totalPlays === 0) {
      if (this.savedInsights.length > 0) {
        this.dashboardBodyEl.appendChild(this.createInsightCard());
      }
      const empty = document.createElement('div');
      empty.className = 'ui-plugins-empty';
      const emptyTitle = document.createElement('div');
      emptyTitle.className = 'ui-plugins-empty-title';
      emptyTitle.textContent = t('dashboardEmptyTitle');
      const emptyDesc = document.createElement('div');
      emptyDesc.className = 'ui-plugins-empty-desc';
      emptyDesc.textContent = t('dashboardEmptyDesc');
      empty.append(emptyTitle, emptyDesc);
      this.dashboardBodyEl.appendChild(empty);
      return;
    }

    // 1. KPI Cards
    const kpiGrid = document.createElement('div');
    kpiGrid.className = 'ui-dashboard-kpi-grid';
    const completionPct =
      data.totalPlays > 0 ? Math.round((data.completedPlays / data.totalPlays) * 100) : 0;

    const listenedSubKey: TranslationKey =
      this.dashboardPeriodDays === 0
        ? 'dashboardKpiListenedSubToday'
        : this.dashboardPeriodDays === 7
          ? 'dashboardKpiListenedSub7d'
          : this.dashboardPeriodDays === 30
            ? 'dashboardKpiListenedSub30d'
            : 'dashboardKpiListenedSubAll';

    const prevCompletionPct =
      data.prevTotalPlays !== null &&
      data.prevCompletedPlays !== null &&
      data.prevTotalPlays > 0
        ? Math.round((data.prevCompletedPlays / data.prevTotalPlays) * 100)
        : null;

    const kpis: Array<{
      label: string;
      value: string;
      sub?: string;
      delta: { text: string; tone: 'positive' | 'negative' | 'neutral' } | null;
      iconSvg: string;
    }> = [
      {
        label: t('dashboardKpiListened'),
        value: this.formatDurationSummary(data.totalListenedMs),
        sub: t(listenedSubKey),
        delta: this.formatDeltaInfo(data.totalListenedMs, data.prevTotalListenedMs),
        iconSvg: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`,
      },
      {
        label: t('dashboardKpiPlays'),
        value: String(data.totalPlays),
        sub: t('dashboardUniqueTracksCount', { count: data.uniqueTracks }),
        delta: this.formatDeltaInfo(data.totalPlays, data.prevTotalPlays),
        iconSvg: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 4 20 12 6 20 6 4"/></svg>`,
      },
      {
        label: t('dashboardKpiCompletion'),
        value: `${completionPct}%`,
        sub: t('dashboardSkippedCount', { count: data.skippedPlays }),
        delta: this.formatDeltaInfo(completionPct, prevCompletionPct),
        iconSvg: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" y1="5" x2="19" y2="19"/></svg>`,
      },
      {
        label: t('dashboardKpiArtists'),
        value: String(data.uniqueArtists),
        delta: this.formatDeltaInfo(data.uniqueArtists, data.prevUniqueArtists),
        iconSvg: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
      },
    ];

    for (const [kpiIdx, kpi] of kpis.entries()) {
      const card = document.createElement('div');
      card.className = `ui-dashboard-kpi-card ${kpiIdx === 0 ? 'is-hero' : ''}`;

      const top = document.createElement('div');
      top.className = 'ui-dashboard-kpi-top';
      const lbl = document.createElement('span');
      lbl.className = 'ui-dashboard-kpi-label';
      lbl.textContent = kpi.label;
      const iconBadge = document.createElement('span');
      iconBadge.className = 'ui-dashboard-kpi-icon';
      iconBadge.innerHTML = kpi.iconSvg;
      top.append(lbl, iconBadge);

      const val = document.createElement('strong');
      val.className = 'ui-dashboard-kpi-value';
      val.textContent = kpi.value;
      card.append(top, val);

      const foot = document.createElement('div');
      foot.className = 'ui-dashboard-kpi-foot';
      if (kpi.sub) {
        const sub = document.createElement('span');
        sub.className = 'ui-dashboard-kpi-sub';
        sub.textContent = kpi.sub;
        foot.appendChild(sub);
      }
      if (kpi.delta) {
        const deltaEl = document.createElement('span');
        deltaEl.className = `ui-dashboard-kpi-delta is-${kpi.delta.tone}`;
        deltaEl.textContent = kpi.delta.text;
        foot.appendChild(deltaEl);
      }
      if (foot.childElementCount > 0) {
        card.appendChild(foot);
      }
      kpiGrid.appendChild(card);
    }
    this.dashboardBodyEl.append(kpiGrid, this.createInsightCard());

    // 2. By Source
    const sourcesCard = document.createElement('div');
    sourcesCard.className = 'ui-dashboard-section-card';
    const sourcesCountText =
      data.byProvider.length === 1
        ? t('dashboardActiveSourceSingular')
        : t('dashboardActiveSourcePlural', { count: data.byProvider.length });
    sourcesCard.appendChild(
      this.createDashboardSectionHeader(t('dashboardSectionSources'), sourcesCountText),
    );

    const totalSourceWeight = Math.max(
      1,
      data.byProvider.reduce((acc, p) => acc + (p.totalListenedMs || p.playCount), 0),
    );
    const segmentedBar = document.createElement('div');
    segmentedBar.className = 'ui-dashboard-segmented-bar';
    for (const item of data.byProvider) {
      const seg = document.createElement('div');
      seg.className = 'ui-dashboard-segmented-seg';
      const weight = item.totalListenedMs || item.playCount;
      const sharePct = (weight / totalSourceWeight) * 100;
      seg.style.width = `${sharePct.toFixed(2)}%`;
      seg.style.background = sourceChartColor(item.provider);
      segmentedBar.appendChild(seg);
    }
    sourcesCard.appendChild(segmentedBar);

    const sourcesList = document.createElement('div');
    sourcesList.className = 'ui-dashboard-sources-list';
    for (const item of data.byProvider) {
      const row = document.createElement('button');
      row.type = 'button';
      const isSelected = this.dashboardProviderFilter === item.provider;
      row.className = `ui-dashboard-source-row-compact ${isSelected ? 'is-selected' : ''}`;
      row.addEventListener('click', () => {
        void this.setDashboardProviderFilter(isSelected ? null : item.provider);
      });
      const color = sourceChartColor(item.provider);
      const weight = item.totalListenedMs || item.playCount;
      const share = (weight / totalSourceWeight) * 100;
      const shareText = share > 0 && share < 1 ? '<1%' : `${Math.round(share)}%`;

      const nameWrap = document.createElement('span');
      nameWrap.className = 'ui-dashboard-source-name';
      const dot = document.createElement('span');
      dot.className = 'ui-dashboard-source-dot';
      dot.style.background = color;
      nameWrap.append(dot, document.createTextNode(this.getProviderDisplayName(item.provider)));

      const stat = document.createElement('span');
      stat.className = 'ui-dashboard-source-stat';
      stat.textContent = `${item.playCount} · ${this.formatDurationSummary(item.totalListenedMs)} · ${shareText}`;

      row.append(nameWrap, stat);
      sourcesList.appendChild(row);
    }
    sourcesCard.appendChild(sourcesList);

    // 24h Activity
    const hoursCard = document.createElement('div');
    hoursCard.className = 'ui-dashboard-section-card';

    const hoursByIndex = new Map<number, number>();
    for (const h of data.byHour) {
      hoursByIndex.set(h.hour, h.playCount);
    }
    let peakHour = 0;
    let peakPlays = -1;
    for (let h = 0; h < 24; h++) {
      const c = hoursByIndex.get(h) ?? 0;
      if (c > peakPlays) {
        peakPlays = c;
        peakHour = h;
      }
    }
    const maxHourPlays = Math.max(1, peakPlays);

    const peakStart = String(peakHour).padStart(2, '0');
    const peakEnd = String((peakHour + 1) % 24).padStart(2, '0');
    const hoursHeader = this.createDashboardSectionHeader(
      t('dashboardSectionHours'),
      peakPlays > 0 ? t('dashboardPeak', { start: peakStart, end: peakEnd }) : '',
    );
    hoursHeader.lastElementChild?.classList.add('is-mono');
    hoursCard.appendChild(hoursHeader);

    const hoursChart = document.createElement('div');
    hoursChart.className = 'ui-dashboard-hours-chart';
    for (let hour = 0; hour < 24; hour++) {
      const count = hoursByIndex.get(hour) ?? 0;
      const col = document.createElement('div');
      col.className = 'ui-dashboard-hour-col';
      const bar = document.createElement('div');
      bar.className = 'ui-dashboard-hour-bar';
      const heightPct = count > 0 ? Math.max(12, Math.round((count / maxHourPlays) * 100)) : 4;
      bar.style.height = `${heightPct}%`;
      bar.classList.add(activityBarTone(count, maxHourPlays, hour === peakHour));
      setPopover(bar, `${String(hour).padStart(2, '0')}h — ${t('dashboardPlaysCount', { count })}`);
      col.appendChild(bar);
      hoursChart.appendChild(col);
    }
    const hoursAxis = document.createElement('div');
    hoursAxis.className = 'ui-dashboard-hours-axis';
    for (const label of ['00h', '06h', '12h', '18h', '23h']) {
      const span = document.createElement('span');
      span.textContent = label;
      hoursAxis.appendChild(span);
    }
    hoursCard.append(hoursChart, hoursAxis);

    // 3. Top Tracks + Top Artists
    const tracksList = document.createElement('div');
    tracksList.className = 'ui-dashboard-rank-list';
    data.topTracks.slice(0, 8).forEach((track, idx) => {
      const item = document.createElement('div');
      item.className = 'ui-dashboard-rank-row';

      const rank = document.createElement('span');
      rank.className = `ui-dashboard-rank-num ${idx === 0 ? 'is-top' : ''}`;
      rank.textContent = String(idx + 1);

      const cover = document.createElement('div');
      cover.className = 'ui-dashboard-thumb';
      if (track.coverUrl) {
        const img = document.createElement('img');
        img.src = track.coverUrl;
        img.alt = '';
        cover.appendChild(img);
      } else {
        cover.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`;
      }

      const info = document.createElement('div');
      info.className = 'ui-dashboard-rank-info';
      const title = document.createElement('div');
      title.className = 'ui-dashboard-rank-title';
      title.textContent = track.title;
      const artist = document.createElement('div');
      artist.className = 'ui-dashboard-rank-sub';
      artist.textContent = track.artist;
      info.append(title, artist);

      const countEl = document.createElement('span');
      countEl.className = 'ui-dashboard-rank-pill';
      countEl.textContent = `${track.playCount}×`;

      item.append(rank, cover, info, countEl);
      tracksList.appendChild(item);
    });
    const avatarPalette = [
      'linear-gradient(135deg, #ff1f5a, #d816b8)',
      'linear-gradient(135deg, #7c5cff, #3b82f6)',
      'linear-gradient(135deg, #ec4899, #f59e0b)',
      'linear-gradient(135deg, #10b981, #06b6d4)',
    ];
    const maxArtistPlays = Math.max(1, ...data.topArtists.map((a) => a.playCount));
    const artistsList = document.createElement('div');
    artistsList.className = 'ui-dashboard-rank-list';
    data.topArtists.slice(0, 8).forEach((artist, idx) => {
      const item = document.createElement('div');
      item.className = 'ui-dashboard-rank-row';

      const rank = document.createElement('span');
      rank.className = `ui-dashboard-rank-num ${idx === 0 ? 'is-top' : ''}`;
      rank.textContent = String(idx + 1);

      const avatar = document.createElement('div');
      avatar.className = 'ui-dashboard-artist-avatar';
      avatar.textContent = this.getArtistInitials(artist.artist);
      avatar.style.background = avatarPalette[idx % avatarPalette.length];

      const info = document.createElement('div');
      info.className = 'ui-dashboard-rank-info';
      const name = document.createElement('div');
      name.className = 'ui-dashboard-rank-title';
      name.textContent = artist.artist;

      const miniTrack = document.createElement('div');
      miniTrack.className = 'ui-dashboard-artist-bar-track';
      const miniFill = document.createElement('div');
      miniFill.className = 'ui-dashboard-artist-bar-fill';
      miniFill.style.width = `${Math.max(8, Math.round((artist.playCount / maxArtistPlays) * 100))}%`;
      miniTrack.appendChild(miniFill);

      const dur = document.createElement('div');
      dur.className = 'ui-dashboard-rank-sub';
      dur.textContent = this.formatDurationSummary(artist.totalListenedMs);
      info.append(name, miniTrack, dur);

      const countEl = document.createElement('span');
      countEl.className = 'ui-dashboard-rank-pill';
      countEl.textContent = `${artist.playCount}×`;

      item.append(rank, avatar, info, countEl);
      artistsList.appendChild(item);
    });
    const loyalList = document.createElement('div');
    loyalList.className = 'ui-dashboard-rank-list';
    (data.loyalArtists ?? []).slice(0, 6).forEach((artist, idx) => {
      const item = document.createElement('div');
      item.className = 'ui-dashboard-rank-row';
      const rank = document.createElement('span');
      rank.className = `ui-dashboard-rank-num ${idx === 0 ? 'is-top' : ''}`;
      rank.textContent = String(idx + 1);
      const avatar = document.createElement('div');
      avatar.className = 'ui-dashboard-artist-avatar';
      avatar.textContent = this.getArtistInitials(artist.artist);
      avatar.style.background = avatarPalette[idx % avatarPalette.length];
      const info = document.createElement('div');
      info.className = 'ui-dashboard-rank-info';
      const name = document.createElement('div');
      name.className = 'ui-dashboard-rank-title';
      name.textContent = artist.artist;
      const sub = document.createElement('div');
      sub.className = 'ui-dashboard-rank-sub';
      sub.textContent = `${this.formatDurationSummary(artist.totalListenedMs)} · ${artist.completedPlays}/${artist.playCount}`;
      info.append(name, sub);
      const pill = document.createElement('span');
      pill.className = 'ui-dashboard-rank-pill is-green';
      pill.textContent = t('dashboardCompletionLabel', {
        pct: Math.round(artist.completionRate * 100),
      });
      item.append(rank, avatar, info, pill);
      loyalList.appendChild(item);
    });

    const skippedList = document.createElement('div');
    skippedList.className = 'ui-dashboard-rank-list';
    (data.mostSkippedTracks ?? []).slice(0, 6).forEach((track, idx) => {
      const item = document.createElement('div');
      item.className = 'ui-dashboard-rank-row';
      const rank = document.createElement('span');
      rank.className = `ui-dashboard-rank-num ${idx === 0 ? 'is-top' : ''}`;
      rank.textContent = String(idx + 1);
      const cover = document.createElement('div');
      cover.className = 'ui-dashboard-thumb';
      if (track.coverUrl) {
        const img = document.createElement('img');
        img.src = track.coverUrl;
        img.alt = '';
        cover.appendChild(img);
      } else {
        cover.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`;
      }
      const info = document.createElement('div');
      info.className = 'ui-dashboard-rank-info';
      const title = document.createElement('div');
      title.className = 'ui-dashboard-rank-title';
      title.textContent = track.title;
      const artist = document.createElement('div');
      artist.className = 'ui-dashboard-rank-sub';
      artist.textContent = track.artist;
      info.append(title, artist);
      const pill = document.createElement('span');
      pill.className = 'ui-dashboard-rank-pill is-amber';
      pill.textContent = t('dashboardSkipsLabel', { count: track.skipCount });
      item.append(rank, cover, info, pill);
      skippedList.appendChild(item);
    });

    const tracksCard = this.createDashboardTabbedCard('tracks', t('dashboardSectionTopTracks'), [
      { label: t('dashboardTabTracksPlayed'), panel: tracksList },
      { label: t('dashboardSectionMostSkipped'), panel: skippedList },
    ]);
    const artistsCard = this.createDashboardTabbedCard('artists', t('dashboardSectionTopArtists'), [
      { label: t('dashboardTabArtistsPlayed'), panel: artistsList },
      { label: t('dashboardTabArtistsLoyal'), panel: loyalList },
    ]);

    // 3b. Consistency & Discovery + Weekday Activity
    const consistencyCard = document.createElement('div');
    consistencyCard.className = 'ui-dashboard-section-card';
    const consistencyTitle = document.createElement('h4');
    consistencyTitle.className = 'ui-dashboard-section-title';
    consistencyTitle.textContent = t('dashboardSectionConsistency');
    consistencyCard.appendChild(consistencyTitle);

    const shufflePct =
      data.totalPlays > 0 ? Math.round((data.shufflePlays / data.totalPlays) * 100) : 0;
    const repeatTotal = data.repeatTrackPlays + data.repeatContextPlays;
    const repeatPct =
      data.totalPlays > 0 ? Math.round((repeatTotal / data.totalPlays) * 100) : 0;
    const formatDays = (n: number): string =>
      n === 1 ? t('dashboardDaySingular') : t('dashboardDaysCount', { count: n });

    const consistencyGrid = document.createElement('div');
    consistencyGrid.className = 'ui-dashboard-consistency-grid';
    const consistencyItems: Array<{ label: string; value: string }> = [
      { label: t('dashboardStreakLabel'), value: formatDays(data.currentStreakDays) },
      { label: t('dashboardActiveDaysLabel'), value: formatDays(data.activeDays) },
      {
        label: t('dashboardDiscoveriesLabel'),
        value: t('dashboardDiscoveriesValue', {
          tracks: data.newTracksCount,
          artists: data.newArtistsCount,
        }),
      },
      { label: t('dashboardModesLabel'), value: `${shufflePct}% · ${repeatPct}%` },
    ];
    for (const cItem of consistencyItems) {
      const box = document.createElement('div');
      box.className = 'ui-dashboard-consistency-item';
      const lbl = document.createElement('span');
      lbl.className = 'ui-dashboard-consistency-label';
      lbl.textContent = cItem.label;
      const val = document.createElement('strong');
      val.className = 'ui-dashboard-consistency-val';
      val.textContent = cItem.value;
      box.append(lbl, val);
      consistencyGrid.appendChild(box);
    }
    consistencyCard.appendChild(consistencyGrid);

    const weekdayCard = document.createElement('div');
    weekdayCard.className = 'ui-dashboard-section-card';
    const weekdayMap = new Map<number, number>();
    for (const w of data.byWeekday ?? []) {
      weekdayMap.set(w.weekday, w.playCount);
    }
    const weekdayOrder = [1, 2, 3, 4, 5, 6, 0];
    const weekdayLabels = t('dashboardWeekdaysShort').split(',');
    const maxWeekdayPlays = Math.max(
      1,
      ...weekdayOrder.map((wd) => weekdayMap.get(wd) ?? 0),
    );
    const peakWeekdayIdx = weekdayOrder.findIndex(
      (wd) => (weekdayMap.get(wd) ?? 0) === maxWeekdayPlays,
    );
    const peakWeekdayName = t('dashboardWeekdaysLong').split(',')[peakWeekdayIdx];
    const weekdayHeader = this.createDashboardSectionHeader(
      t('dashboardSectionWeekdays'),
      peakWeekdayName ? t('dashboardPeakDay', { day: peakWeekdayName }) : '',
    );
    weekdayHeader.lastElementChild?.classList.add('is-mono');
    weekdayCard.appendChild(weekdayHeader);

    const weekdayChart = document.createElement('div');
    weekdayChart.className = 'ui-dashboard-weekdays-chart';
    weekdayOrder.forEach((wd, idx) => {
      const count = weekdayMap.get(wd) ?? 0;
      const label = weekdayLabels[idx] ?? String(wd);
      const col = document.createElement('div');
      col.className = 'ui-dashboard-weekday-col';
      const barWrap = document.createElement('div');
      barWrap.className = 'ui-dashboard-weekday-bar-wrap';
      const bar = document.createElement('div');
      bar.className = 'ui-dashboard-weekday-bar';
      const heightPct = count > 0 ? Math.max(12, Math.round((count / maxWeekdayPlays) * 100)) : 4;
      bar.style.height = `${heightPct}%`;
      bar.classList.add(activityBarTone(count, maxWeekdayPlays, idx === peakWeekdayIdx));
      setPopover(bar, `${label} — ${t('dashboardPlaysCount', { count })}`);
      barWrap.appendChild(bar);
      const lbl = document.createElement('span');
      lbl.className = 'ui-dashboard-weekday-label';
      lbl.textContent = label;
      col.append(barWrap, lbl);
      weekdayChart.appendChild(col);
    });
    weekdayCard.appendChild(weekdayChart);

    // 4. Recent History
    const recentCard = document.createElement('div');
    recentCard.className = 'ui-dashboard-section-card is-plain';
    const recentCount = data.recentPlays.length;
    const recentCountText =
      recentCount === 1
        ? t('dashboardPlayCountSingular')
        : t('dashboardPlaysCount', { count: recentCount });
    const recentToolbar = document.createElement('div');
    recentToolbar.className = 'ui-dashboard-recent-toolbar';

    const recentFilterPills = document.createElement('div');
    recentFilterPills.className = 'ui-dashboard-filters';
    const recentList = document.createElement('div');
    recentList.className = 'ui-dashboard-recent-list';

    const recentPillButtons = new Map<typeof this.dashboardRecentFilter, HTMLButtonElement>();
    const recentFilterDefs: Array<{
      id: 'all' | 'completed' | 'skipped' | 'liked';
      key: TranslationKey;
    }> = [
      { id: 'all', key: 'dashboardRecentAll' },
      { id: 'completed', key: 'dashboardRecentCompleted' },
      { id: 'skipped', key: 'dashboardRecentSkipped' },
      { id: 'liked', key: 'dashboardRecentLiked' },
    ];
    for (const f of recentFilterDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `ui-dashboard-filter-btn ${f.id === this.dashboardRecentFilter ? 'is-active' : ''}`;
      btn.textContent = t(f.key);
      btn.addEventListener('click', () => {
        this.dashboardRecentFilter = f.id;
        for (const [id, b] of recentPillButtons.entries()) {
          b.classList.toggle('is-active', id === f.id);
        }
        this.renderRecentPlaysList(recentList, data.recentPlays);
      });
      recentPillButtons.set(f.id, btn);
      recentFilterPills.appendChild(btn);
    }

    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'ui-dashboard-search-input';
    searchInput.placeholder = t('dashboardSearchPlaceholder');
    searchInput.value = this.dashboardRecentSearch;
    searchInput.addEventListener('input', () => {
      this.dashboardRecentSearch = searchInput.value;
      this.renderRecentPlaysList(recentList, data.recentPlays);
    });

    recentToolbar.append(recentFilterPills, searchInput);
    recentCard.append(recentToolbar, recentList);
    this.renderRecentPlaysList(recentList, data.recentPlays);

    // Em "Hoje" o gráfico semanal teria uma barra só
    const whenCards = this.dashboardPeriodDays === 0 ? [hoursCard] : [hoursCard, weekdayCard];
    this.dashboardBodyEl.append(
      this.createDashboardBlock(t('dashboardBlockTop'), [tracksCard, artistsCard]),
      this.createDashboardBlock(t('dashboardBlockWhen'), whenCards),
      this.createDashboardBlock(t('dashboardBlockHow'), [sourcesCard, consistencyCard]),
      this.createDashboardBlock(t('dashboardSectionRecent'), [recentCard], recentCountText),
    );
  }

  private renderRecentPlaysList(
    container: HTMLElement,
    events: TelemetryDashboard['recentPlays'],
  ): void {
    container.replaceChildren();
    const q = this.dashboardRecentSearch.trim().toLowerCase();
    const filtered = events.filter((ev) => {
      if (this.dashboardRecentFilter === 'completed' && !ev.completed) return false;
      if (this.dashboardRecentFilter === 'skipped' && !ev.skipped) return false;
      if (this.dashboardRecentFilter === 'liked' && !ev.liked) return false;
      if (q) {
        const hay = `${ev.title} ${ev.artist}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    for (const ev of filtered.slice(0, 25)) {
      const row = document.createElement('div');
      row.className = 'ui-dashboard-recent-row';

      const cover = document.createElement('div');
      cover.className = 'ui-dashboard-thumb';
      if (ev.coverUrl) {
        const img = document.createElement('img');
        img.src = ev.coverUrl;
        img.alt = '';
        cover.appendChild(img);
      } else {
        cover.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`;
      }

      const info = document.createElement('div');
      info.className = 'ui-dashboard-rank-info';
      const title = document.createElement('div');
      title.className = 'ui-dashboard-rank-title';
      title.textContent = ev.title;
      const sub = document.createElement('div');
      sub.className = 'ui-dashboard-rank-sub';
      sub.textContent = `${ev.artist} · ${this.getProviderDisplayName(ev.provider)}`;
      info.append(title, sub);

      const badges = document.createElement('div');
      badges.className = 'ui-dashboard-recent-badges';
      if (ev.liked) {
        const heart = document.createElement('span');
        heart.className = 'ui-dashboard-liked-icon';
        heart.setAttribute('role', 'img');
        heart.setAttribute('aria-label', t('dashboardBadgeLiked'));
        heart.innerHTML = HEART_FILLED_ICON;
        badges.appendChild(heart);
      }
      if (ev.completed) {
        const b = document.createElement('span');
        b.className = 'ui-dashboard-badge is-completed';
        b.textContent = t('dashboardBadgeCompleted');
        badges.appendChild(b);
      }
      if (ev.skipped) {
        const b = document.createElement('span');
        b.className = 'ui-dashboard-badge is-skipped';
        b.textContent = t('dashboardBadgeSkipped');
        badges.appendChild(b);
      }

      const dur = document.createElement('span');
      dur.className = 'ui-dashboard-recent-dur';
      dur.textContent =
        ev.durationMs > 0
          ? `${this.formatClockMs(ev.listenedMs)} / ${this.formatClockMs(ev.durationMs)}`
          : this.formatClockMs(ev.listenedMs);

      row.append(cover, info, badges, dur);
      container.appendChild(row);
    }
  }
}
