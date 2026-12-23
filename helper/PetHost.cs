// Fish with U — native window host.
//
// A borderless, transparent, always-on-top WPF window that hosts a WebView2
// control showing the pet page served by the plugin's loopback HTTP server.
// The host owns everything the page cannot do from a browser: window geometry,
// click-through, OS-level speech (SAPI), folder picking and link opening.
//
// Protocol (one JSON object per line):
//   stdin  — commands from the plugin   {"t":"quit"} ...
//   stdout — events to the plugin       "@pet {\"t\":\"ready\"}"
//   page   — window.chrome.webview.postMessage(JSON.stringify({...}))
//
// Build (C# 5, .NET Framework 4.x):
//   csc /nologo /target:winexe /platform:x64 /win32manifest:app.manifest /out:PetHost.exe
//       /r:PresentationFramework.dll /r:PresentationCore.dll /r:WindowsBase.dll /r:System.Xaml.dll
//       /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Speech.dll
//       /r:System.Web.Extensions.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll
//       /r:Microsoft.Web.WebView2.Core.dll /r:Microsoft.Web.WebView2.Wpf.dll PetHost.cs
using System;
using RectangleF = System.Drawing.RectangleF;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Speech.Synthesis;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Ellipse = System.Windows.Shapes.Ellipse;
using Rectangle = System.Windows.Shapes.Rectangle;
using Shape = System.Windows.Shapes.Shape;

namespace DshDesktopPet
{
    internal static class Native
    {
        internal const int GWL_EXSTYLE = -20;
        internal const int WS_EX_TRANSPARENT = 0x00000020;
        internal const int WS_EX_NOACTIVATE = 0x08000000;
        internal const int WS_EX_TOOLWINDOW = 0x00000080;
        internal const uint SWP_NOMOVE = 0x0002;
        internal const uint SWP_NOSIZE = 0x0001;
        internal const uint SWP_NOACTIVATE = 0x0010;
        internal const uint SWP_FRAMECHANGED = 0x0020;
        internal static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);

        internal delegate bool EnumChildProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("user32.dll")]
        internal static extern int GetWindowLong(IntPtr hWnd, int nIndex);

        [DllImport("user32.dll")]
        internal static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);

        [DllImport("user32.dll")]
        internal static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int x, int y, int cx, int cy, uint flags);

        [DllImport("user32.dll")]
        internal static extern bool EnumChildWindows(IntPtr hWndParent, EnumChildProc callback, IntPtr lParam);

        [DllImport("user32.dll")]
        internal static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        internal static extern bool GetCursorPos(out POINT point);

        [DllImport("user32.dll")]
        internal static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

        [DllImport("user32.dll")]
        internal static extern IntPtr SetCapture(IntPtr hWnd);

        [DllImport("user32.dll")]
        internal static extern IntPtr GetCapture();

        [DllImport("user32.dll")]
        internal static extern bool ReleaseCapture();

        [DllImport("user32.dll")]
        internal static extern short GetAsyncKeyState(int vKey);

        [DllImport("user32.dll")]
        internal static extern uint GetDpiForWindow(IntPtr hWnd);

        internal const int VK_LBUTTON = 0x01;

        [DllImport("user32.dll")]
        internal static extern IntPtr MonitorFromWindow(IntPtr hWnd, uint flags);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        internal static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);

        [StructLayout(LayoutKind.Sequential)]
        internal struct POINT
        {
            public int X;
            public int Y;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct RECT
        {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct MONITORINFO
        {
            public int cbSize;
            public RECT rcMonitor;
            public RECT rcWork;
            public uint dwFlags;
        }

        internal const uint MONITOR_DEFAULTTONEAREST = 2;
        internal const uint SWP_NOZORDER = 0x0004;
        internal const int WM_MOUSEMOVE = 0x0200;
        internal const int WM_LBUTTONUP = 0x0202;
        internal const int WM_CAPTURECHANGED = 0x0215;
        internal const int WM_POINTERUP = 0x0247;

        [DllImport("user32.dll")]
        internal static extern int SetWindowRgn(IntPtr hWnd, IntPtr hRgn, bool redraw);

        [DllImport("gdi32.dll")]
        internal static extern bool DeleteObject(IntPtr handle);

        [DllImport("user32.dll")]
        internal static extern bool InvalidateRect(IntPtr hWnd, IntPtr rect, bool erase);

        // ---- streaming audio (winmm waveOut) -----------------------------------
        internal delegate void WaveOutProc(IntPtr hwo, uint uMsg, IntPtr dwInstance, IntPtr dwParam1, IntPtr dwParam2);

        [DllImport("winmm.dll")]
        internal static extern int waveOutOpen(out IntPtr hwo, IntPtr uDeviceID, ref WAVEFORMATEX pwfx, WaveOutProc dwCallback, IntPtr dwInstance, uint fdwOpen);

        [DllImport("winmm.dll")]
        internal static extern int waveOutPrepareHeader(IntPtr hwo, IntPtr pwh, int cbwh);

        [DllImport("winmm.dll")]
        internal static extern int waveOutWrite(IntPtr hwo, IntPtr pwh, int cbwh);

        [DllImport("winmm.dll")]
        internal static extern int waveOutUnprepareHeader(IntPtr hwo, IntPtr pwh, int cbwh);

        [DllImport("winmm.dll")]
        internal static extern int waveOutReset(IntPtr hwo);

        [DllImport("winmm.dll")]
        internal static extern int waveOutPause(IntPtr hwo);

        [DllImport("winmm.dll")]
        internal static extern int waveOutRestart(IntPtr hwo);

        [DllImport("winmm.dll")]
        internal static extern int waveOutClose(IntPtr hwo);

        [StructLayout(LayoutKind.Sequential, Pack = 1)]
        internal struct WAVEFORMATEX
        {
            public ushort wFormatTag;
            public ushort nChannels;
            public uint nSamplesPerSec;
            public uint nAvgBytesPerSec;
            public ushort nBlockAlign;
            public ushort wBitsPerSample;
            public ushort cbSize;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct WAVEHDR
        {
            public IntPtr lpData;
            public uint dwBufferLength;
            public uint dwBytesRecorded;
            public IntPtr dwUser;
            public uint dwFlags;
            public uint dwLoops;
            public IntPtr lpNext;
            public IntPtr reserved;
        }

        internal const uint WHDR_DONE = 0x00000001;
    }

    /// <summary>
    /// One speech bubble drawn by WPF itself. It is a separate always-on-top window that never takes
    /// focus and lets clicks fall through, so it can sit above her head or over her chest without
    /// clipping against the pet window and without swallowing a drag.
    /// </summary>
    internal sealed class BubbleWindow : Window
    {
        private readonly TextBlock _text;
        private IntPtr _handle;
        private readonly Border _border;
        private readonly StackPanel _row;
        private readonly Rectangle[] _bars;
        private readonly double[] _levels = new double[5];
        private bool _wave;

        internal BubbleWindow(double fontSize, double maxWidth)
        {
            WindowStyle = WindowStyle.None;
            AllowsTransparency = true;
            Background = Brushes.Transparent;
            ResizeMode = ResizeMode.NoResize;
            ShowActivated = false;
            ShowInTaskbar = false;
            Topmost = true;
            SizeToContent = SizeToContent.WidthAndHeight;
            MaxWidth = maxWidth;
            _text = new TextBlock
            {
                TextWrapping = TextWrapping.Wrap,
                FontSize = fontSize,
                LineHeight = fontSize * 1.55,
                Foreground = DefaultInk,
                FontFamily = DefaultFont,
                VerticalAlignment = VerticalAlignment.Center,
            };
            // Five bars that grow with the microphone level, the way a recorder's meter does.
            _bars = new Rectangle[5];
            var meter = new StackPanel
            {
                Orientation = Orientation.Horizontal,
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(0, 0, 7, 0),
                Visibility = Visibility.Collapsed,
            };
            for (int i = 0; i < _bars.Length; i++)
            {
                _bars[i] = new Rectangle
                {
                    Width = 3,
                    Height = 4,
                    RadiusX = 1.5,
                    RadiusY = 1.5,
                    Margin = new Thickness(1.5, 0, 1.5, 0),
                    Fill = DefaultAccent,
                };
                meter.Children.Add(_bars[i]);
            }
            _row = new StackPanel { Orientation = Orientation.Horizontal, MaxWidth = maxWidth };
            _row.Children.Add(meter);
            _row.Children.Add(_text);
            // A horizontal StackPanel measures its children with infinite width, so the TextBlock never
            // wrapped: long text grew one very wide line that ran off screen and looked truncated.
            _text.MaxWidth = Math.Max(80, maxWidth - 24);
            _border = new Border
            {
                Background = DefaultSurface,
                BorderBrush = DefaultBorder,
                BorderThickness = new Thickness(1.5),
                CornerRadius = new CornerRadius(14),
                Padding = new Thickness(12, 8, 12, 9),
                MaxWidth = maxWidth,
                Child = _row,
            };
            Content = _border;
            SourceInitialized += delegate
            {
                IntPtr handle = new WindowInteropHelper(this).Handle;
                _handle = handle;
                int style = Native.GetWindowLong(handle, -20);
                Native.SetWindowLong(handle, -20, style | Native.WS_EX_NOACTIVATE | Native.WS_EX_TOOLWINDOW | Native.WS_EX_TRANSPARENT);
            };
        }

        /// <summary>
        /// Put the bubble back on top of the topmost band. The pet window re-raises itself on a timer,
        /// which would otherwise push the bubble behind her model.
        /// </summary>
        internal void RaiseAbove()
        {
            if (_handle == IntPtr.Zero || !IsVisible) return;
            Native.SetWindowPos(_handle, Native.HWND_TOPMOST, 0, 0, 0, 0,
                Native.SWP_NOMOVE | Native.SWP_NOSIZE | Native.SWP_NOACTIVATE);
        }

        private static Brush DefaultSurface { get { return new SolidColorBrush(Color.FromRgb(255, 251, 244)); } }
        private static Brush DefaultInk { get { return new SolidColorBrush(Color.FromRgb(50, 56, 84)); } }
        private static Brush DefaultBorder { get { return new SolidColorBrush(Color.FromRgb(80, 96, 152)); } }
        private static Brush DefaultAccent { get { return new SolidColorBrush(Color.FromRgb(47, 127, 224)); } }
        private static FontFamily DefaultFont { get { return new FontFamily("Microsoft YaHei UI"); } }

        /// <summary>Apply the user's text size, colours and font to this bubble.</summary>
        internal void ApplyStyle(double fontSize, string color, string background, string fontFamily)
        {
            if (fontSize >= 9 && fontSize <= 40) _text.FontSize = fontSize;
            _text.LineHeight = _text.FontSize * 1.55;
            if (!string.IsNullOrWhiteSpace(fontFamily))
            {
                try { _text.FontFamily = new FontFamily(fontFamily); } catch { }
            }
            Brush ink = ParseBrush(color);
            _text.Foreground = ink ?? DefaultInk;
            Brush surface = ParseBrush(background);
            _border.Background = surface ?? DefaultSurface;
            _border.BorderBrush = surface == null ? DefaultBorder : (ink ?? DefaultInk);
        }

        private static Brush ParseBrush(string value)
        {
            if (string.IsNullOrWhiteSpace(value)) return null;
            try
            {
                var brush = new BrushConverter().ConvertFromString(value) as Brush;
                if (brush != null) brush.Freeze();
                return brush;
            }
            catch { return null; }
        }

        /// <summary>Show or hide the microphone meter and feed it a 0–1 level.</summary>
        internal void SetWave(bool visible, double level)
        {
            if (visible != _wave)
            {
                _wave = visible;
                _row.Children[0].Visibility = visible ? Visibility.Visible : Visibility.Collapsed;
                if (!visible) Array.Clear(_levels, 0, _levels.Length);
            }
            if (!visible) return;
            // Shift the history so the bars read as recent motion, not a single volume bar.
            for (int i = _levels.Length - 1; i > 0; i--) _levels[i] = _levels[i - 1];
            _levels[0] = Math.Min(1, Math.Max(0, level));
            for (int i = 0; i < _bars.Length; i++)
            {
                double value = _levels[i];
                _bars[i].Height = Math.Max(4, 4 + value * 14);
                _bars[i].Opacity = 0.45 + value * 0.55;
            }
        }

        /// <summary>
        /// Show `text` wrapped inside one bubble, centred on `anchorX` and either above or below
        /// `anchorY`. The anchor and the work area are in physical screen pixels, the units Windows
        /// itself positions windows in; `scale` is physical pixels per DIP on the pet's monitor, so
        /// the bubble's DIP size can be clamped in that same space. Long text is not cut mid-line:
        /// the bubble grows, and only a character budget (`maxChars`) can stop it. An empty text
        /// hides the bubble.
        /// </summary>
        internal void Say(string text, double anchorX, double anchorY, double scale, bool above, int maxChars, Rect work)
        {
            if (string.IsNullOrEmpty(text)) { Hide(); return; }
            // The page owns the budget; the host only enforces it so a runaway transcript cannot
            // produce a window taller than the screen.
            int most = maxChars > 0 ? maxChars : 300;
            if (text.Length > most) text = text.Substring(0, Math.Max(1, most - 1)).TrimEnd() + "…";
            bool wasVisible = IsVisible;
            // A first Show() paints the window before it has been measured and moved, so a
            // re-shown bubble briefly appears at the old size/position. Keep it transparent
            // for that one layout pass instead.
            if (!wasVisible) { Opacity = 0; Show(); }
            _text.Text = text;
            UpdateLayout();
            if (_handle == IntPtr.Zero) { if (!wasVisible) Opacity = 1; return; }
            if (scale <= 0) scale = 1;
            // `ActualWidth` is in DIPs, while the window is about to render on the pet's monitor,
            // so scale is exactly the factor that turns it into the size it will occupy there.
            double width = ActualWidth * scale;
            double height = ActualHeight * scale;
            double minLeft = work.Left + 4;
            double maxLeft = Math.Max(minLeft, work.Right - width - 4);
            double minTop = work.Top + 4;
            double maxTop = Math.Max(minTop, work.Bottom - height - 4);
            int left = (int)Math.Round(Math.Min(Math.Max(anchorX - width / 2, minLeft), maxLeft));
            int top = (int)Math.Round(Math.Min(Math.Max(above ? anchorY - height - 4 : anchorY, minTop), maxTop));
            // Position natively: WPF's Left/Top are DIPs of whatever DPI WPF currently believes the
            // window has, and re-converting a DIP position there is what let a high-DPI screen push
            // the bubble away from the point the page had measured.
            Native.SetWindowPos(_handle, Native.HWND_TOPMOST, left, top, 0, 0,
                Native.SWP_NOSIZE | Native.SWP_NOZORDER | Native.SWP_NOACTIVATE);
            RaiseAbove();
            // Only now, with the text measured and the window in place, let it show.
            if (!wasVisible) Opacity = 1;
        }
    }

    public sealed class Options
    {
        public string Url = "";
        public string DataDir = "";
        public bool HasPosition;
        public double X;
        public double Y;
        public double Width = 360;
        public double Height = 420;
        public bool Topmost = true;
        public bool ClickThrough;
        public bool AllowOffscreen;
        public bool ObsCapture;
        public bool DevTools;

        public static Options Parse(string[] args)
        {
            if (args == null) return null;
            var options = new Options();
            for (int i = 0; i < args.Length; i++)
            {
                string key = args[i];
                string value = (i + 1 < args.Length) ? args[i + 1] : null;
                switch (key)
                {
                    case "--url": options.Url = value ?? ""; i++; break;
                    case "--data": options.DataDir = value ?? ""; i++; break;
                    case "--x": options.X = ParseDouble(value, 0); options.HasPosition = true; i++; break;
                    case "--y": options.Y = ParseDouble(value, 0); options.HasPosition = true; i++; break;
                    case "--w": options.Width = ParseDouble(value, 360); i++; break;
                    case "--h": options.Height = ParseDouble(value, 420); i++; break;
                    case "--topmost": options.Topmost = value != "0"; i++; break;
                    case "--offscreen": options.AllowOffscreen = value == "1"; i++; break;
                    case "--clickthrough": options.ClickThrough = value == "1"; i++; break;
                    case "--obs-capture": options.ObsCapture = value == "1"; i++; break;
                    case "--devtools": options.DevTools = value == "1"; i++; break;
                }
            }
            return options.Url.Length > 0 ? options : null;
        }

        private static double ParseDouble(string value, double fallback)
        {
            double parsed;
            return double.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out parsed) ? parsed : fallback;
        }
    }

    public sealed class PetWindow : Window
    {
        // The default 100KB cap would silently drop a long bubble-history snapshot relayed
        // between the pet page and the history window; the list is session-bounded anyway.
        private static readonly JavaScriptSerializer Serializer = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };
        private static readonly object OutputLock = new object();
        private static readonly Stream StandardOutput = Console.OpenStandardOutput();
        private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);

        private readonly Options _options;
        private readonly Canvas _hitLayer;
        private readonly WebView2 _web;
        // Two independent bubbles: one over her head for what she says, one on her chest for what the
        // microphone heard. Both are plain WPF windows, so neither costs a second WebView2 renderer.
        private BubbleWindow _speechBubble;
        private BubbleWindow _voiceBubble;
        private readonly Brush _hitBrush = new SolidColorBrush(Color.FromArgb(1, 0, 0, 0));
        private readonly DispatcherTimer _topmostTimer;
        private readonly Dictionary<Prompt, string> _speechIds = new Dictionary<Prompt, string>();
        private readonly object _audioLock = new object();
        private System.Media.SoundPlayer _clipPlayer;
        private System.Threading.Timer _clipTimer;
        private string _clipFile;
        private string _clipId;
        private object _clipToken;
        // Streaming PCM playback (MiniMax stream): waveOut queue filled chunk by chunk.
        private sealed class WaveBuffer { public IntPtr Data; public IntPtr Header; }
        private IntPtr _waveOut = IntPtr.Zero;
        private string _waveId;
        private bool _waveEnded;
        private bool _waveStarted;
        private readonly List<WaveBuffer> _waveBuffers = new List<WaveBuffer>();
        private DispatcherTimer _waveTimer;
        private bool _audioMuted;

        private IntPtr _hwnd;
        private SpeechSynthesizer _synth;
        private bool _interactive;
        private bool _clickThrough;
        private bool _topmost;
        private bool _allowOffscreen;
        private bool _obsCapture;
        private bool _closed;
        private bool _dragging;
        private Native.POINT _dragCursor;
        private Native.RECT _dragRect;
        private int _dragTravel;
        private int _lastDragX;
        private int _lastDragY;
        // Touch drags come from the page (`pointermove` with screenX/screenY) instead of the mouse
        // cursor: `GetCursorPos` and `GetAsyncKeyState(VK_LBUTTON)` know nothing about a finger.
        private bool _touchDrag;
        private bool _touchStarted;
        private int _touchLastX;
        private int _touchLastY;
        private int _touchOffsetX;
        private int _touchOffsetY;
        // Only the owned input window may have a region. WebView2 always renders the full frame.
        private Window _input;
        private IntPtr _inputHandle;
        private bool _inputActive;
        private bool _hasDom;
        private bool _routingPending;
        private TouchDevice _finger;
        private string _maskCells;
        private int _maskCols;
        private int _maskRows;
        private double _maskX, _maskY, _maskW, _maskH;
        private IList<double[]> _hitRegions;
        // The inputs the current window region was built from, so a mask that did not change does
        // not rebuild (and repaint) the window three times a second.
        private string _regionSignature;
        // The "clip to her silhouette" switch. Off means the window keeps its rectangular shape, so
        // touch in the transparent area is swallowed again — that is the point of the switch.
        private bool _touchMaskOn = true;
        private readonly DispatcherTimer _cursorTimer;
        private Native.POINT _lastCursor;
        private bool _cursorReported;
        // The window is created with Opacity 0 and revealed on the page's first painted
        // frame: a layered window with a WebView2 child otherwise shows one blank
        // composite before the pet appears, which read as a white flash on startup.
        private bool _revealed;
        private readonly DispatcherTimer _revealTimer;

        private void ReportCursor(object sender, EventArgs e)
        {
            ReportCursor(false);
        }

        // `force` answers a page request: the timer only reports a *changed* position, so a pointer that
        // stops moving would otherwise never be reported again and her gaze would go stale.
        private void ReportCursor(bool force)
        {
            Native.POINT cursor;
            Native.RECT rect;
            if (!IsVisible || _dragging || !Native.GetCursorPos(out cursor) || !Native.GetWindowRect(_hwnd, out rect)) return;
            cursor.X -= rect.Left;
            cursor.Y -= rect.Top;
            if (!force && _cursorReported && cursor.X == _lastCursor.X && cursor.Y == _lastCursor.Y) return;
            _cursorReported = true;
            _lastCursor = cursor;
            double scale = Math.Max(1.0, Native.GetDpiForWindow(_hwnd) / 96.0);
            PostToPage(new Dictionary<string, object> { { "t", "cursor" }, { "x", cursor.X / scale }, { "y", cursor.Y / scale } });
        }
        private DispatcherTimer _dragTimer;
        private const int DragThresholdPx = 5;
        private Window _settingsWindow;
        private WebView2 _settingsWeb;
        private bool _settingsSpeech;
        private Window _historyWindow;
        private WebView2 _historyWeb;

        private async void OpenSettings()
        {
            if (_settingsWindow != null) { _settingsWindow.Activate(); return; }
            var view = new WebView2();
            var window = new Window { Title = "鱼你一起 · 设置", Width = 470, Height = 640, Content = view, Owner = this, WindowStartupLocation = WindowStartupLocation.CenterScreen };
            _settingsWindow = window;
            _settingsWeb = view;
            window.Closed += delegate
            {
                _settingsWindow = null;
                _settingsWeb = null;
                view.Dispose();
                // The dialog can *preview* a size while the slider is dragged; one that was never
                // saved must not outlive it, so the page is asked to apply the setting again.
                PostToPage(new Dictionary<string, object> { { "t", "reflow" } });
            };
            window.Show();
            try
            {
                await view.EnsureCoreWebView2Async(_web.CoreWebView2.Environment);
                if (_settingsWindow != window) return;
                view.CoreWebView2.NewWindowRequested += delegate(object sender, CoreWebView2NewWindowRequestedEventArgs args) { args.Handled = true; };
                string address = _options.Url + "&view=settings";
                view.CoreWebView2.NavigationStarting += delegate(object sender, CoreWebView2NavigationStartingEventArgs args) { args.Cancel = args.Uri != address; };
                view.CoreWebView2.PermissionRequested += delegate(object sender, CoreWebView2PermissionRequestedEventArgs request)
                {
                    Uri source;
                    if (_settingsWeb == view && request.IsUserInitiated && request.PermissionKind == CoreWebView2PermissionKind.Microphone
                        && Uri.TryCreate(request.Uri, UriKind.Absolute, out source)
                        && source.GetLeftPart(UriPartial.Authority) == new Uri(address).GetLeftPart(UriPartial.Authority))
                    {
                        request.State = CoreWebView2PermissionState.Allow;
                        request.Handled = true;
                    }
                };
                view.CoreWebView2.WebMessageReceived += delegate(object sender, CoreWebView2WebMessageReceivedEventArgs args) {
                    if (args.Source != address) return;
                    var message = Parse(args.TryGetWebMessageAsString());
                    if (message == null) return;
                    switch (GetString(message, "t")) {
                        case "close-settings": window.Close(); break;
                        case "speak": _settingsSpeech = true; HandlePageMessage(message); break;
                        case "hide": case "open-url": case "stop-speech": case "pick-folder": case "copy": case "play-audio": case "stop-audio": HandlePageMessage(message); break;
                        // Dragging the size slider previews on her real window; the dialog is not the
                        // window, so it cannot do this itself.
                        case "resize": Resize(GetDouble(message, "w", Width), GetDouble(message, "h", Height)); break;
                        case "host-info":
                            if (view.CoreWebView2 != null) view.CoreWebView2.PostWebMessageAsJson(Serializer.Serialize(HostInfo()));
                            break;
                    }
                };
                view.CoreWebView2.NavigationCompleted += delegate { if (_settingsWeb == view) view.CoreWebView2.PostWebMessageAsJson(Serializer.Serialize(new { t = "voices", v = CollectVoices() })); };
                view.CoreWebView2.Navigate(address);
            }
            catch (Exception ex) { if (_settingsWindow == window) { MessageBox.Show(window, ex.Message, "鱼你一起 · 设置"); window.Close(); } }
        }

        // The bubble history gets its own small window (like settings) instead of covering
        // the pet: the pet page owns the list, so this window only displays what the host
        // relays to it — a full snapshot on request, then one entry at a time as she speaks.
        private async void OpenHistory()
        {
            if (_historyWindow != null) { _historyWindow.Activate(); return; }
            var view = new WebView2();
            var window = new Window { Title = "鱼你一起 · 气泡历史记录", Width = 420, Height = 540, Content = view, Owner = this, WindowStartupLocation = WindowStartupLocation.CenterScreen };
            _historyWindow = window;
            _historyWeb = view;
            window.Closed += delegate
            {
                _historyWindow = null;
                _historyWeb = null;
                view.Dispose();
            };
            window.Show();
            try
            {
                await view.EnsureCoreWebView2Async(_web.CoreWebView2.Environment);
                if (_historyWindow != window) return;
                view.CoreWebView2.NewWindowRequested += delegate(object sender, CoreWebView2NewWindowRequestedEventArgs args) { args.Handled = true; };
                string address = _options.Url + "&view=history";
                view.CoreWebView2.NavigationStarting += delegate(object sender, CoreWebView2NavigationStartingEventArgs args) { args.Cancel = args.Uri != address; };
                view.CoreWebView2.WebMessageReceived += delegate(object sender, CoreWebView2WebMessageReceivedEventArgs args) {
                    if (args.Source != address) return;
                    var message = Parse(args.TryGetWebMessageAsString());
                    if (message == null) return;
                    switch (GetString(message, "t")) {
                        case "close-history": window.Close(); break;
                        case "history-request": PostToPage(new Dictionary<string, object> { { "t", "history-request" } }); break;
                        case "host-info":
                            if (view.CoreWebView2 != null) view.CoreWebView2.PostWebMessageAsJson(Serializer.Serialize(HostInfo()));
                            break;
                    }
                };
                view.CoreWebView2.Navigate(address);
            }
            catch (Exception ex) { if (_historyWindow == window) { MessageBox.Show(window, ex.Message, "鱼你一起 · 历史记录"); window.Close(); } }
        }

        public PetWindow(Options options)
        {
            _options = options;
            _topmost = options.Topmost;
            _allowOffscreen = options.AllowOffscreen;
            _obsCapture = options.ObsCapture;
            Title = "Fish with U";
            WindowStyle = WindowStyle.None;
            AllowsTransparency = true;
            Background = Brushes.Transparent;
            Topmost = options.Topmost;
            ShowInTaskbar = false;
            ShowActivated = Environment.GetEnvironmentVariable("PET_ACTIVATE") == "1";
            ResizeMode = ResizeMode.NoResize;
            WindowStartupLocation = WindowStartupLocation.Manual;
            // The plugin asks for the size the settings want and cannot see this screen: fit the
            // request to the work area before the window even exists, so it never opens taller than
            // the display (and then has to be cut back while the page is still laying itself out).
            double initialWidth = options.Width;
            double initialHeight = options.Height;
            ClampToWorkArea(ref initialWidth, ref initialHeight);
            Width = initialWidth;
            Height = initialHeight;
            PlaceInitially();

            _hitLayer = new Canvas { Background = Brushes.Transparent };
            _web = new WebView2 { DefaultBackgroundColor = System.Drawing.Color.Transparent };
            if (Environment.GetEnvironmentVariable("PET_PLAINWIN") == "1")
            {
                Content = _web;
            }
            else
            {
                var grid = new Grid();
                grid.Children.Add(_hitLayer);
                grid.Children.Add(_web);
                Content = grid;
            }

            _topmostTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(2) };
            _topmostTimer.Tick += OnTopmostTick;
            _cursorTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(40) };
            _cursorTimer.Tick += ReportCursor;
            _cursorTimer.Start();
            // Invisible until the page proves it has painted; a slow/failed WebView2
            // still shows up, just three seconds later.
            Opacity = 0;
            _revealTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(3) };
            _revealTimer.Tick += delegate { Reveal(); };
            _revealTimer.Start();

            SourceInitialized += OnSourceInitialized;
            Loaded += OnLoaded;
            Closed += OnClosed;
            IsVisibleChanged += delegate { UpdateInput(); };
            LocationChanged += delegate { AlignInput(); };
            SizeChanged += delegate { AlignInput(); };
        }

        // ---- lifecycle ---------------------------------------------------------

        /// <summary>
        /// Reveal the first painted frame. The page calls this once after its initial
        /// layout; the timer is the fallback for a page that never reports back.
        /// </summary>
        private void Reveal()
        {
            if (_revealed) return;
            _revealed = true;
            _revealTimer.Stop();
            Opacity = 1;
            UpdateInput();
        }

        /// <summary>
        /// Shrink a requested window size until it fits the work area, keeping its shape. Both values
        /// are WPF units, and so is SystemParameters.WorkArea, so nothing is converted here.
        /// </summary>
        private static void ClampToWorkArea(ref double width, ref double height)
        {
            if (width < 60) width = 60;
            if (height < 60) height = 60;
            Rect work = SystemParameters.WorkArea;
            if (work.Width <= 0 || work.Height <= 0) return;
            double factor = Math.Min(1.0, Math.Min(work.Width / width, work.Height / height));
            if (factor >= 1.0) return;
            width = Math.Max(60, Math.Round(width * factor));
            height = Math.Max(60, Math.Round(height * factor));
        }

        private void PlaceInitially()
        {
            // SystemParameters.WorkArea is already reported in the DIPs WPF positions with. Dividing
            // it by the DPI scale shrank the usable area to 1/scale, which parked the pet (and every
            // restored position it clamped) in the top-left corner of a high-DPI screen.
            Rect work = SystemParameters.WorkArea;
            if (_options.HasPosition)
            {
                Left = _options.X;
                Top = _options.Y;
                // A restored position must be reachable even if dragging may go off screen.
                ClampRestoredPosition(work);
                return;
            }
            Left = Math.Max(work.Left, work.Right - Width - 24);
            Top = Math.Max(work.Top, work.Bottom - Height - 24);
        }

        /// <summary>Bring a restored position back inside the screen, ignoring the off-screen allowance.</summary>
        private void ClampRestoredPosition(Rect work)
        {
            if (_hwnd != IntPtr.Zero) { ClampToScreen(); return; }
            double maxLeft = Math.Max(work.Left, work.Right - Width);
            double maxTop = Math.Max(work.Top, work.Bottom - Height);
            Left = Math.Min(Math.Max(Left, work.Left), maxLeft);
            Top = Math.Min(Math.Max(Top, work.Top), maxTop);
        }

        private void OnSourceInitialized(object sender, EventArgs e)        {
            _hwnd = new WindowInteropHelper(this).Handle;
            var source = HwndSource.FromHwnd(_hwnd);
            if (source != null) source.AddHook(WndProc);
            ApplyExtendedStylesIfEnabled();
            if (_options.ClickThrough) SetClickThrough(true);
            ClampToScreen();
            _topmostTimer.Start();
        }

        /// <summary>
        /// Native dragging. The page only reports the press; a short timer then
        /// follows the cursor in physical pixels while the left button is held.
        /// Polling the key state avoids depending on which window owns the mouse
        /// capture, and measuring from the cursor avoids any drift.
        /// </summary>
        private IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
        {
            if ((msg == Native.WM_LBUTTONUP || msg == Native.WM_POINTERUP) && _dragging) EndDrag();
            return IntPtr.Zero;
        }

        private void StartDrag(Dictionary<string, object> message)
        {
            if (_dragging || _hwnd == IntPtr.Zero) return;
            Native.RECT rect;
            if (!Native.GetWindowRect(_hwnd, out rect)) return;
            _dragRect = rect;
            _dragTravel = 0;
            _lastDragX = _lastDragY = 0;
            _dragging = true;
            _touchDrag = GetBool(message, "touch", false);
            _touchStarted = false;
            _touchLastX = _touchLastY = 0;
            _touchOffsetX = _touchOffsetY = 0;
            if (_touchDrag)
            {
                // A finger drags by absolute screen coordinates the page keeps sending; there is no
                // button state to poll and no mouse cursor to follow.
                if (message.ContainsKey("x") && message.ContainsKey("y")) MoveTouch(GetDouble(message, "x", 0), GetDouble(message, "y", 0));
                return;
            }
            if (!Native.GetCursorPos(out _dragCursor))
            {
                _dragging = false;
                return;
            }
            // Capture the mouse for this window. GetAsyncKeyState is NOT reliable here: when the
            // foreground window belongs to a higher-integrity process (Task Manager, an elevated
            // fullscreen app), UIPI blocks the call and it returns 0. The old timer read that as
            // "button released" and ended the drag on its first tick. With capture, the release
            // arrives as WM_LBUTTONUP on this window (handled in WndProc) instead.
            Native.SetCapture(_hwnd);
            if (_dragTimer == null)
            {
                _dragTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(16) };
                _dragTimer.Tick += delegate(object sender, EventArgs args)
                {
                    if (!_dragging) return;
                    // Capture is the primary signal; the key-state query is only a fallback for the
                    // (rare) case capture could not be taken. It can still be blocked by UIPI, so it
                    // must never override a capture we own.
                    bool held = Native.GetCapture() == _hwnd
                        || (Native.GetAsyncKeyState(Native.VK_LBUTTON) & 0x8000) != 0;
                    if (!held) EndDrag();
                    else FollowCursor();
                };
            }
            if (Environment.GetEnvironmentVariable("PET_DEBUG") == "1")
            {
                Emit("log", new Dictionary<string, object> { { "level", "warn" }, { "m", string.Format("drag-start rect={0},{1} origin={2},{3} hasXY={4}", rect.Left, rect.Top, _dragCursor.X, _dragCursor.Y, message.ContainsKey("x")) } });
            }
            _dragTimer.Start();
        }

        /// <summary>`screenX/screenY` are CSS pixels relative to the screen, as the page reports them.</summary>
        private void MoveTouch(double screenX, double screenY)
        {
            if (!_dragging || !_touchDrag || _hwnd == IntPtr.Zero) return;
            double scale = DpiScale();
            int x = (int)Math.Round(screenX * scale);
            int y = (int)Math.Round(screenY * scale);
            if (!_touchStarted) { _touchStarted = true; _touchLastX = x; _touchLastY = y; return; }
            int dx = x - _touchLastX;
            int dy = y - _touchLastY;
            if (dx == 0 && dy == 0) return;
            _touchLastX = x;
            _touchLastY = y;
            _touchOffsetX += dx;
            _touchOffsetY += dy;
            _dragTravel = Math.Abs(_touchOffsetX) + Math.Abs(_touchOffsetY);
            if (_dragTravel <= DragThresholdPx) return;
            PostToPage(new Dictionary<string, object> { { "t", "drag-motion" }, { "x", dx / scale }, { "y", dy / scale } });
            Native.SetWindowPos(_hwnd, IntPtr.Zero, _dragRect.Left + _touchOffsetX, _dragRect.Top + _touchOffsetY, 0, 0,
                Native.SWP_NOSIZE | Native.SWP_NOZORDER | Native.SWP_NOACTIVATE);
        }

        private void FollowCursor()
        {
            Native.POINT cursor;
            if (!Native.GetCursorPos(out cursor)) return;
            int dx = cursor.X - _dragCursor.X;
            int dy = cursor.Y - _dragCursor.Y;
            int travel = Math.Abs(dx) + Math.Abs(dy);
            if (travel > _dragTravel) _dragTravel = travel;
            if (_dragTravel <= DragThresholdPx) return;
            if (dx == _lastDragX && dy == _lastDragY) return;
            double dpiScale = DpiScale();
            PostToPage(new Dictionary<string, object> { { "t", "drag-motion" }, { "x", (dx - _lastDragX) / dpiScale }, { "y", (dy - _lastDragY) / dpiScale } });
            _lastDragX = dx;
            _lastDragY = dy;
            // Move in device pixels so dragging matches the cursor exactly.
            Native.SetWindowPos(_hwnd, IntPtr.Zero, _dragRect.Left + dx, _dragRect.Top + dy, 0, 0,
                Native.SWP_NOSIZE | Native.SWP_NOZORDER | Native.SWP_NOACTIVATE);
        }

        private void EndDrag()
        {
            if (!_dragging) return;
            bool touch = _touchDrag;
            if (!touch) FollowCursor();
            _dragging = false;
            _touchDrag = false;
            if (_dragTimer != null) _dragTimer.Stop();
            // Give the capture taken in StartDrag back; a mouse drag ends on WM_LBUTTONUP.
            if (!touch && Native.GetCapture() == _hwnd) Native.ReleaseCapture();
            bool moved = _dragTravel > DragThresholdPx;
            if (Environment.GetEnvironmentVariable("PET_DEBUG") == "1")
            {
                Emit("log", new Dictionary<string, object> { { "level", "warn" }, { "m", string.Format("drag-end travel={0} moved={1} rect={2},{3}", _dragTravel, moved, _dragRect.Left, _dragRect.Top) } });
            }
            if (moved && !_allowOffscreen) ClampToScreen();
            PostToPage(new Dictionary<string, object> { { "t", "drag-end" }, { "moved", moved } });
            if (!moved) return;
            // Report after the pending move messages so Left and Top are current.
            Dispatcher.BeginInvoke((Action)delegate()
            {
                Emit("moved", new Dictionary<string, object> { { "x", Left }, { "y", Top } });
            });
        }

        private async void OnLoaded(object sender, RoutedEventArgs e)
        {
            try
            {
                var environmentOptions = new CoreWebView2EnvironmentOptions
                {
                    AdditionalBrowserArguments = "--autoplay-policy=no-user-gesture-required"
                };
                if (Environment.GetEnvironmentVariable("PET_SOFTWARE") == "1")
                {
                    environmentOptions.AdditionalBrowserArguments += " --disable-gpu --disable-gpu-compositing";
                }
                string userData = Path.Combine(_options.DataDir.Length > 0 ? _options.DataDir : Path.GetTempPath(), "webview2");
                Directory.CreateDirectory(userData);
                CoreWebView2Environment environment;
                if (Environment.GetEnvironmentVariable("PET_NOOPTIONS") == "1")
                {
                    environment = await CoreWebView2Environment.CreateAsync(null, userData, null);
                }
                else
                {
                    environment = await CoreWebView2Environment.CreateAsync(null, userData, environmentOptions);
                }
                await _web.EnsureCoreWebView2Async(environment);
                // A restored position is only corrected when it is unreachable.
                if (!_allowOffscreen || !IsFullyOnScreen()) ClampToScreen();

                CoreWebView2Settings settings = _web.CoreWebView2.Settings;                settings.AreDefaultContextMenusEnabled = false;
                settings.AreDevToolsEnabled = _options.DevTools;
                settings.IsZoomControlEnabled = false;
                settings.IsStatusBarEnabled = false;
                settings.IsWebMessageEnabled = true;

                _web.CoreWebView2.WebMessageReceived += OnWebMessageReceived;
                _web.CoreWebView2.NavigationCompleted += OnNavigationCompleted;
                _web.CoreWebView2.ProcessFailed += OnProcessFailed;
                // A finger held still for half a second makes WPF raise a right-click (press-and-hold)
                // and swallow the pointer; that is exactly the "hold to talk" gesture, so turn the
                // system gestures off and keep our own timer.
                try
                {
                    Stylus.SetIsPressAndHoldEnabled(_web, false);
                    Stylus.SetIsFlicksEnabled(_web, false);
                    Stylus.SetIsPressAndHoldEnabled(this, false);
                    Stylus.SetIsFlicksEnabled(this, false);
                }
                catch { /* older touch stacks */ }
                // Push-to-talk needs the microphone. WebView2 asks the app first, and without an answer the
                // request is refused, so grant it to the pet's own loopback page only. Camera, geolocation and
                // everything else stay denied.
                _web.CoreWebView2.PermissionRequested += delegate(object source, CoreWebView2PermissionRequestedEventArgs request)
                {
                    bool ours = request.Uri != null && (request.Uri.StartsWith("http://127.0.0.1", StringComparison.OrdinalIgnoreCase)
                        || request.Uri.StartsWith("http://localhost", StringComparison.OrdinalIgnoreCase));
                    if (ours && request.PermissionKind == CoreWebView2PermissionKind.Microphone)
                    {
                        request.State = CoreWebView2PermissionState.Allow;
                        request.Handled = true;
                    }
                };
                _web.CoreWebView2.Navigate(_options.Url);
                _web.CoreWebView2.NavigationCompleted += delegate { _cursorReported = false; };
                Emit("ready", null);
            }
            catch (Exception ex)
            {
                Emit("fatal", new Dictionary<string, object> { { "m", ex.Message } });
                Close();
            }
        }

        private void OnNavigationCompleted(object sender, CoreWebView2NavigationCompletedEventArgs e)
        {
            Emit("navigated", new Dictionary<string, object> { { "ok", e.IsSuccess }, { "status", e.HttpStatusCode } });
        }

        private void OnProcessFailed(object sender, CoreWebView2ProcessFailedEventArgs e)
        {
            Emit("log", new Dictionary<string, object>
            {
                { "level", "error" },
                { "m", "webview process failed: " + e.ProcessFailedKind }
            });
        }

        private void OnTopmostTick(object sender, EventArgs e)
        {
            if (!_topmost || _closed || _hwnd == IntPtr.Zero || !IsVisible) return;
            Native.SetWindowPos(_hwnd, Native.HWND_TOPMOST, 0, 0, 0, 0, Native.SWP_NOMOVE | Native.SWP_NOSIZE | Native.SWP_NOACTIVATE);
            // Raising the pet puts it above every other topmost window, bubbles included: put them
            // back on top straight away.
            if (_speechBubble != null) _speechBubble.RaiseAbove();
            if (_voiceBubble != null) _voiceBubble.RaiseAbove();
            // Only pull the window back when the user has not allowed it to sit off screen.
            if (!_dragging && !_allowOffscreen) ClampToScreen();
        }

        private void OnClosed(object sender, EventArgs e)
        {
            _closed = true;
            _topmostTimer.Stop();
            _cursorTimer.Stop();
            try { _revealTimer.Stop(); } catch { }
            try { if (_speechBubble != null) _speechBubble.Close(); } catch { }
            try { if (_voiceBubble != null) _voiceBubble.Close(); } catch { }
            try { StopSpeech(); } catch { }
            try { if (_synth != null) _synth.Dispose(); } catch { }
            try { StopAudio(); } catch { }
            try { _web.Dispose(); } catch { }
            Emit("closed", null);
        }

        // ---- window behaviour --------------------------------------------------

        private void ApplyExtendedStyles()
        {
            if (_hwnd == IntPtr.Zero) return;
            // OBS's window list filters out WS_EX_TOOLWINDOW windows. Dropping the bit (while the
            // hidden WPF owner keeps the window off the taskbar) makes "Fish with U" selectable
            // in Window Capture; the owner and the separate input window keep their own styles.
            int style = Native.GetWindowLong(_hwnd, Native.GWL_EXSTYLE);
            if (_obsCapture) style &= ~Native.WS_EX_TOOLWINDOW;
            else style |= Native.WS_EX_TOOLWINDOW;
            // WS_EX_NOACTIVATE on this layered window makes Windows Graphics Capture refuse
            // it (GraphicsCaptureItem creation fails, so OBS WGC stays black). Keep the bit
            // off while OBS capture is enabled; the input window stays no-activate anyway.
            if (!_interactive && !_obsCapture) style |= Native.WS_EX_NOACTIVATE;
            else style &= ~Native.WS_EX_NOACTIVATE;
            if (_clickThrough || _inputActive) style |= Native.WS_EX_TRANSPARENT;
            else style &= ~Native.WS_EX_TRANSPARENT;
            Native.SetWindowLong(_hwnd, Native.GWL_EXSTYLE, style);
        }

        /// <summary>Diagnostics: skip the extended styles so a plain layered window can be compared.</summary>
        private void ApplyExtendedStylesIfEnabled()
        {
            if (Environment.GetEnvironmentVariable("PET_NOSTYLES") == "1")
            {
                Emit("log", new Dictionary<string, object> { { "level", "warn" }, { "m", "extended styles skipped (PET_NOSTYLES)" } });
                return;
            }
            ApplyExtendedStyles();
        }

        private void BuildInput()
        {
            _input = new Window {
                Owner = this, Title = "Fish with U Input", WindowStyle = WindowStyle.None,
                AllowsTransparency = true, Background = _hitBrush, ShowActivated = false,
                ShowInTaskbar = false, ResizeMode = ResizeMode.NoResize, Topmost = _topmost,
                Left = Left, Top = Top, Width = ActualWidth, Height = ActualHeight
            };
            _inputHandle = new WindowInteropHelper(_input).EnsureHandle();
            int style = Native.GetWindowLong(_inputHandle, Native.GWL_EXSTYLE);
            Native.SetWindowLong(_inputHandle, Native.GWL_EXSTYLE, style | Native.WS_EX_NOACTIVATE | Native.WS_EX_TOOLWINDOW);
            _input.MouseLeftButtonDown += delegate(object s, MouseButtonEventArgs e) {
                if (_finger == null) InputEvent("pointerdown", e.GetPosition(_input), 0);
            };
            _input.MouseMove += delegate(object s, MouseEventArgs e) {
                if (_finger == null && e.LeftButton == MouseButtonState.Pressed) InputEvent("pointermove", e.GetPosition(_input), 0);
            };
            _input.MouseRightButtonUp += delegate(object s, MouseButtonEventArgs e) {
                e.Handled = true;
                if (_finger != null || !_inputActive) return;
                Point p = e.GetPosition(_input);
                Dispatcher.BeginInvoke((Action)delegate {
                    if (_closed || !_inputActive || !IsVisible) return;
                    PostToPage(new Dictionary<string, object> { { "t", "pet-input" },
                        { "kind", "contextmenu" }, { "x", p.X }, { "y", p.Y } });
                });
            };
            _input.TouchDown += delegate(object s, TouchEventArgs e) {
                e.Handled = true;
                if (_finger == null) {
                    if (!e.TouchDevice.Capture(_input)) return;
                    _finger = e.TouchDevice;
                }
                InputEvent("pointerdown", e.GetTouchPoint(_input).Position, e.TouchDevice.Id + 1);
            };
            _input.TouchMove += delegate(object s, TouchEventArgs e) {
                e.Handled = true;
                if (_finger == e.TouchDevice) InputEvent("pointermove", e.GetTouchPoint(_input).Position, _finger.Id + 1);
            };
            _input.TouchUp += delegate(object s, TouchEventArgs e) {
                e.Handled = true;
                if (_finger != e.TouchDevice) return;
                InputEvent("pointerup", e.GetTouchPoint(_input).Position, _finger.Id + 1);
                _finger = null;
                e.TouchDevice.Capture(null);
            };
            _input.LostTouchCapture += delegate(object s, TouchEventArgs e) {
                if (_finger != e.TouchDevice) return;
                InputEvent("pointercancel", new Point(), _finger.Id + 1);
                _finger = null;
            };
        }

        private void InputEvent(string kind, Point p, int id)
        {
            Point screen = _input.PointToScreen(p);
            double scale = DpiScale();
            PostToPage(new Dictionary<string, object> {
                { "t", "pet-input" }, { "kind", kind }, { "id", id }, { "x", p.X }, { "y", p.Y },
                { "sx", screen.X / scale }, { "sy", screen.Y / scale }
            });
        }

        private void AlignInput()
        {
            Native.RECT rect;
            if (_closed || _input == null || !_input.IsVisible || !Native.GetWindowRect(_hwnd, out rect)) return;
            Native.SetWindowPos(_inputHandle, IntPtr.Zero, rect.Left, rect.Top, rect.Right - rect.Left,
                rect.Bottom - rect.Top, Native.SWP_NOACTIVATE | Native.SWP_NOZORDER);
        }

        // DOM controls need real WebView2 input, including wheel, focus and text entry.
        private void UpdateInput()
        {
            if (_closed || _input == null || _routingPending) return;
            // Leave the WebView2 callback before changing native input routing.
            _routingPending = true;
            Dispatcher.BeginInvoke((Action)delegate {
                _routingPending = false;
                if (!_closed) RouteInput();
            });
        }

        private void RouteInput()
        {
            bool visible = _revealed && IsVisible && _touchMaskOn && _regionSignature != null && !_clickThrough;
            bool active = visible && !_interactive && !_hasDom;
            if (active == _inputActive && visible == _input.IsVisible) return;
            _inputActive = active;
            // Keep the owned window mapped across menu opens; only the two layered HWNDs
            // swap hit testing. Leave Chromium's child window styles alone.
            int style = Native.GetWindowLong(_inputHandle, Native.GWL_EXSTYLE);
            Native.SetWindowLong(_inputHandle, Native.GWL_EXSTYLE, active
                ? style & ~Native.WS_EX_TRANSPARENT : style | Native.WS_EX_TRANSPARENT);
            ApplyExtendedStyles();
            if (visible && !_input.IsVisible) {
                _input.Show();
                AlignInput();
            } else if (!visible && _input.IsVisible) _input.Hide();
        }

        /// <summary>
        /// Rebuild the near-invisible opaque shapes that make the layered window
        /// hit-testable. Pixels outside every shape keep alpha 0 and pass input
        /// through to the windows underneath.
        /// </summary>
        private void SetHitRegions(IList<double[]> regions)
        {
            _hitRegions = regions;
            _hasDom = false;
            if (regions != null) foreach (double[] box in regions)
                if (box.Length > 4 && box[4] < 0.5) _hasDom = true;
            UpdateInput();
            _hitLayer.Children.Clear();
            if (regions == null) return;
            foreach (double[] region in regions)
            {
                if (region == null || region.Length < 4) continue;
                double width = region[2];
                double height = region[3];
                if (width <= 0 || height <= 0) continue;
                Shape shape = (region.Length > 4 && region[4] > 0.5) ? (Shape)new Ellipse() : new Rectangle();
                shape.Width = width;
                shape.Height = height;
                shape.Fill = _hitBrush;
                Canvas.SetLeft(shape, region[0]);
                Canvas.SetTop(shape, region[1]);
                _hitLayer.Children.Add(shape);
            }
            // The DOM surfaces move with the panel, so the window region has to follow.
            ApplyWindowRegion();
        }

        /// <summary>
        /// Only the input surface follows the sampled silhouette.
        /// </summary>
        private void ApplyWindowRegion(bool force = false)
        {
            if (_hwnd == IntPtr.Zero) return;
            if (!_touchMaskOn) return;   // the switch is off: no region, the window stays rectangular
            if (string.IsNullOrEmpty(_maskCells)) return;
            if (_input == null) BuildInput();
            string signature = RegionSignature();
            if (!force && signature == _regionSignature) return;
            bool any = false;
            double scale = DpiScale();
            using (var region = new System.Drawing.Region())
            {
                region.MakeEmpty();
                bool[] cells = MaskCells();
                if (cells != null)
                {
                    // Cells are relative to the canvas rectangle the page reported, not to the window.
                    double originX = _maskX * scale;
                    double originY = _maskY * scale;
                    double cellW = _maskW * scale / _maskCols;
                    double cellH = _maskH * scale / _maskRows;
                    for (int row = 0; row < _maskRows; row++)
                    {
                        int start = -1;
                        for (int col = 0; col <= _maskCols; col++)
                        {
                            bool on = col < _maskCols && cells[row * _maskCols + col];
                            if (on) { if (start < 0) start = col; continue; }
                            if (start < 0) continue;
                            // One cell of halo on every side: the mask is sampled a few times a second,
                            // and a swaying tail must never be cut by a slightly stale cell.
                            region.Union(new System.Drawing.Rectangle(
                                (int)Math.Floor(originX + start * cellW - cellW), (int)Math.Floor(originY + row * cellH - cellH),
                                (int)Math.Ceiling((col - start) * cellW + 2 * cellW), (int)Math.Ceiling(cellH + 2 * cellH)));
                            any = true;
                            start = -1;
                        }
                    }
                }
                if (!any) return;   // nothing sampled yet: keep whatever region is in place
                using (System.Drawing.Graphics graphics = System.Drawing.Graphics.FromHwnd(IntPtr.Zero))
                {
                    IntPtr handle = region.GetHrgn(graphics);
                    if (handle == IntPtr.Zero) return;
                    if (Native.SetWindowRgn(_inputHandle, handle, true) == 0)
                    {
                        Native.DeleteObject(handle);
                        return;
                    }
                    _regionSignature = signature;
                }
            }
            UpdateInput();
        }

        private void SetTouchMask(bool enabled)
        {
            _touchMaskOn = enabled;
            // The signature only says "these inputs were built"; a re-enable must rebuild regardless.
            _regionSignature = null;
            if (_hwnd == IntPtr.Zero) return;
            if (enabled)
            {
                ApplyWindowRegion(true);
                return;
            }
            _maskCells = null;
            UpdateInput();
        }

        /// <summary>
        /// Everything the region is computed from, so it can be rebuilt only when one of these
        /// inputs actually changed. Rounded to device pixels, because the region is.
        /// </summary>
        private string RegionSignature()
        {
            double scale = DpiScale();
            var builder = new StringBuilder();
            builder.Append(_maskCols).Append('x').Append(_maskRows).Append('@')
                .Append((int)Math.Round(_maskX * scale)).Append(',')
                .Append((int)Math.Round(_maskY * scale)).Append(',')
                .Append((int)Math.Round(_maskW * scale)).Append(',')
                .Append((int)Math.Round(_maskH * scale)).Append('|');
            if (_maskCells != null) builder.Append(_maskCells);
            return builder.ToString();
        }

        /// <summary>The mask as a cleaned-up cell grid, or null when the page has not sent one yet.</summary>
        private bool[] MaskCells()
        {
            if (string.IsNullOrEmpty(_maskCells) || _maskCols <= 0 || _maskRows <= 0 || _maskW <= 0 || _maskH <= 0) return null;
            var cells = new bool[_maskCols * _maskRows];
            int length = Math.Min(cells.Length, _maskCells.Length);
            for (int i = 0; i < length; i++) cells[i] = _maskCells[i] == '1';
            // Close the mask before it becomes a window region: a cell dropped on a thin, swaying
            // tail used to punch a rectangular hole through her, and the desktop showed through it.
            return CloseMask(cells, _maskCols, _maskRows);
        }

        /// <summary>
        /// Fill the narrow gaps in the alpha mask (dilate, then erode, with a 3x3 element). The page
        /// samples every cell sixteen times, so an interior gap only means the sampling missed a thin
        /// strand; a one-cell gap is filled, and the outer silhouette keeps its cell-accurate edge
        /// because the erosion undoes the dilation.
        /// </summary>
        private static bool[] CloseMask(bool[] source, int cols, int rows)
        {
            var dilated = new bool[source.Length];
            for (int row = 0; row < rows; row++)
            {
                for (int col = 0; col < cols; col++)
                {
                    if (!source[row * cols + col]) continue;
                    for (int dy = -1; dy <= 1; dy++)
                    {
                        int y = row + dy;
                        if (y < 0 || y >= rows) continue;
                        for (int dx = -1; dx <= 1; dx++)
                        {
                            int x = col + dx;
                            if (x < 0 || x >= cols) continue;
                            dilated[y * cols + x] = true;
                        }
                    }
                }
            }
            var closed = new bool[source.Length];
            for (int row = 0; row < rows; row++)
            {
                for (int col = 0; col < cols; col++)
                {
                    if (!dilated[row * cols + col]) continue;
                    bool keep = true;
                    for (int dy = -1; dy <= 1 && keep; dy++)
                    {
                        int y = row + dy;
                        if (y < 0 || y >= rows) continue;
                        for (int dx = -1; dx <= 1; dx++)
                        {
                            int x = col + dx;
                            // Outside the sampled grid counts as empty, so the erosion gives back
                            // exactly the cell the dilation added at her silhouette.
                            if (x < 0 || x >= cols) continue;
                            if (!dilated[y * cols + x]) { keep = false; break; }
                        }
                    }
                    closed[row * cols + col] = keep;
                }
            }
            return closed;
        }

        private void MoveTo(double x, double y)
        {
            Left = x;
            Top = y;
            // The bubbles live in their own windows, so they have to follow her.
            LayoutBubbles();
        }

        // ---- bubbles -----------------------------------------------------------

        private string _speechBubbleText = string.Empty;
        private string _voiceBubbleText = string.Empty;
        private double _speechBubbleX, _speechBubbleY, _voiceBubbleX, _voiceBubbleY;
        private bool _speechBubbleAbove = true, _voiceBubbleAbove;
        private int _speechBubbleMax = 320;
        private int _voiceBubbleMax = 300;
        private bool _voiceWave;
        private double _voiceLevel;
        private double _bubbleFontSize;
        private string _bubbleColor = string.Empty;
        private string _bubbleBackground = string.Empty;
        private string _bubbleFontFamily = string.Empty;

        /// <summary>Show (or hide) one of the two bubbles; `kind` is "speech" or "voice".</summary>
        private void ShowBubble(Dictionary<string, object> message)
        {
            string kind = GetString(message, "kind") ?? "speech";
            string text = GetString(message, "text") ?? string.Empty;
            bool visible = GetBool(message, "visible", true);
            double x = GetDouble(message, "x", Width / 2);
            double y = GetDouble(message, "y", 0);
            // The page can send the anchor as a fraction of the window instead of pixels. Pixels mix
            // three coordinate systems (CSS px, device-independent px, physical px) that disagree at
            // 125 %/150 % scaling and on wide screens; a fraction of the window cannot.
            double kx = GetDouble(message, "kx", double.NaN);
            double ky = GetDouble(message, "ky", double.NaN);
            if (!double.IsNaN(kx)) x = kx * Width;
            if (!double.IsNaN(ky)) y = ky * Height;
            bool above = GetBool(message, "above", kind != "voice");
            int most = (int)GetDouble(message, "max", 0);
            _bubbleFontSize = GetDouble(message, "fontSize", _bubbleFontSize);
            _bubbleColor = GetString(message, "color") ?? _bubbleColor;
            _bubbleBackground = GetString(message, "background") ?? _bubbleBackground;
            _bubbleFontFamily = GetString(message, "fontFamily") ?? _bubbleFontFamily;
            if (kind == "voice")
            {
                _voiceBubbleText = visible ? text : string.Empty;
                _voiceBubbleX = x;
                _voiceBubbleY = y;
                _voiceBubbleAbove = above;
                if (most > 0) _voiceBubbleMax = most;
                _voiceWave = visible && GetBool(message, "wave", false);
                if (!_voiceWave) _voiceLevel = 0;
            }
            else
            {
                _speechBubbleText = visible ? text : string.Empty;
                _speechBubbleX = x;
                _speechBubbleY = y;
                _speechBubbleAbove = above;
                if (most > 0) _speechBubbleMax = most;
            }
            LayoutBubbles();
        }

        private void LayoutBubbles()
        {
            ShowOne(ref _speechBubble, _speechBubbleText, _speechBubbleX, _speechBubbleY, _speechBubbleAbove, 15, 320, false, _speechBubbleMax);
            ShowOne(ref _voiceBubble, _voiceBubbleText, _voiceBubbleX, _voiceBubbleY, _voiceBubbleAbove, 12, 260, _voiceWave, _voiceBubbleMax);
        }

        private void ShowOne(ref BubbleWindow window, string text, double x, double y, bool above, double fontSize, double maxWidth, bool wave, int maxChars)
        {
            if (string.IsNullOrEmpty(text))
            {
                if (window != null && window.IsVisible) window.Hide();
                return;
            }
            if (window == null) window = new BubbleWindow(fontSize, maxWidth);
            window.ApplyStyle(_bubbleFontSize, _bubbleColor, _bubbleBackground, _bubbleFontFamily);
            window.SetWave(wave, wave ? _voiceLevel : 0);
            // Anchor against the window's real position: `Left`/`Top` are WPF's logical values, which do
            // not have to match a window that a drag moved with SetWindowPos. That mismatch is why the
            // bubbles drifted away from her. Everything below is physical pixels, the units
            // GetWindowRect and SetWindowPos speak; the DIP size of the bubble is scaled once.
            double scale = DpiScale();
            if (scale <= 0) scale = 1;
            double originX = Left;
            double originY = Top;
            Native.RECT frame;
            if (Native.GetWindowRect(_hwnd, out frame))
            {
                originX = frame.Left / scale;
                originY = frame.Top / scale;
            }
            if (Environment.GetEnvironmentVariable("PET_DEBUG") == "1")
            {
                Emit("log", new Dictionary<string, object> { { "level", "info" }, { "m", string.Format(
                    "bubble {0} origin=({1:F1},{2:F1}) size=({3:F0}x{4:F0}) offset=({5:F1},{6:F1}) dpi={7:F2}",
                    window == _voiceBubble ? "voice" : "speech", originX, originY, Width, Height, x, y, scale) } });
            }
            window.Say(text, (originX + x) * scale, (originY + y) * scale, scale, above, maxChars, PhysicalWorkArea());
        }

        /// <summary>The input bubble's microphone meter: on while recording, fed by `voice-level`.</summary>
        private void SetVoiceLevel(double level)
        {
            _voiceLevel = Math.Min(1, Math.Max(0, level));
            if (Environment.GetEnvironmentVariable("PET_DEBUG") == "1")
            {
                Emit("log", new Dictionary<string, object> { { "level", "info" }, { "m", string.Format("voice-level {0:F2} wave={1} bubble={2}", _voiceLevel, _voiceWave, _voiceBubble != null && _voiceBubble.IsVisible) } });
            }
            if (_voiceBubble != null && _voiceBubble.IsVisible) _voiceBubble.SetWave(_voiceWave, _voiceLevel);
        }

        /// <summary>
        /// Make one CSS pixel equal one WPF DIP. WebView2 can rasterize at a zoom
        /// unrelated to the window size, which shrank her and misplaced every
        /// coordinate the page sends; adjusting the zoom converges in one round.
        /// </summary>
        private void MatchViewport(double cssWidth, double cssHeight)
        {
            if (_web.CoreWebView2 == null || cssWidth <= 0 || _web.ActualWidth <= 0) return;
            double current = _web.ZoomFactor;
            if (current <= 0) current = 1;
            // The page reports its viewport at the zoom in force; the element knows its DIP size.
            double target = current * _web.ActualWidth / cssWidth;
            if (Math.Abs(target - current) < 0.02) return;
            _web.ZoomFactor = Math.Min(5, Math.Max(0.25, target));
        }

        /// <summary>Whether enough of the window is visible to grab it.</summary>
        private bool IsFullyOnScreen()
        {
            if (_hwnd == IntPtr.Zero) return true;
            Native.RECT rect;
            if (!Native.GetWindowRect(_hwnd, out rect)) return true;
            IntPtr monitor = Native.MonitorFromWindow(_hwnd, Native.MONITOR_DEFAULTTONEAREST);
            var info = new Native.MONITORINFO();
            info.cbSize = Marshal.SizeOf(typeof(Native.MONITORINFO));
            if (monitor == IntPtr.Zero || !Native.GetMonitorInfo(monitor, ref info)) return true;
            // Keep at least a 60 px strip reachable on both axes.
            int visibleX = Math.Min(rect.Right, info.rcWork.Right) - Math.Max(rect.Left, info.rcWork.Left);
            int visibleY = Math.Min(rect.Bottom, info.rcWork.Bottom) - Math.Max(rect.Top, info.rcWork.Top);
            return visibleX >= 60 && visibleY >= 60;
        }

        /// <summary>Move the window into its monitor's work area, entirely in device pixels.</summary>
        private void ClampToScreen()
        {
            if (_hwnd == IntPtr.Zero) return;
            Native.RECT rect;
            if (!Native.GetWindowRect(_hwnd, out rect)) return;
            IntPtr monitor = Native.MonitorFromWindow(_hwnd, Native.MONITOR_DEFAULTTONEAREST);
            var info = new Native.MONITORINFO();
            info.cbSize = Marshal.SizeOf(typeof(Native.MONITORINFO));
            if (monitor == IntPtr.Zero || !Native.GetMonitorInfo(monitor, ref info)) return;
            int width = rect.Right - rect.Left;
            int height = rect.Bottom - rect.Top;
            int maxLeft = Math.Max(info.rcWork.Left, info.rcWork.Right - width);
            int maxTop = Math.Max(info.rcWork.Top, info.rcWork.Bottom - height);
            int left = Math.Min(Math.Max(rect.Left, info.rcWork.Left), Math.Max(info.rcWork.Left, maxLeft));
            int top = Math.Min(Math.Max(rect.Top, info.rcWork.Top), Math.Max(info.rcWork.Top, maxTop));
            if (left == rect.Left && top == rect.Top) return;
            Native.SetWindowPos(_hwnd, IntPtr.Zero, left, top, 0, 0,
                Native.SWP_NOSIZE | Native.SWP_NOZORDER | Native.SWP_NOACTIVATE);
        }

        /** Device pixels per WPF unit for this window. */
        private double DpiScale()
        {
            uint dpi = _hwnd == IntPtr.Zero ? 96u : Native.GetDpiForWindow(_hwnd);
            return dpi <= 0 ? 1.0 : dpi / 96.0;
        }

        /// <summary>
        /// The work area of the monitor her window is on, in physical pixels. GetMonitorInfo reports
        /// physical pixels at any DPI, which is the unit the window geometry is handled in.
        /// </summary>
        private bool TryWorkArea(out Native.MONITORINFO info)
        {
            info = new Native.MONITORINFO();
            info.cbSize = Marshal.SizeOf(typeof(Native.MONITORINFO));
            if (_hwnd == IntPtr.Zero) return false;
            IntPtr monitor = Native.MonitorFromWindow(_hwnd, Native.MONITOR_DEFAULTTONEAREST);
            return monitor != IntPtr.Zero && Native.GetMonitorInfo(monitor, ref info);
        }

        /// <summary>
        /// The work area of the pet's own monitor, in physical pixels — the space a bubble window may
        /// occupy. GetMonitorInfo reports physical pixels at any DPI; SystemParameters.WorkArea is
        /// already in DIPs, so it is only the fallback and is scaled to pixels, never divided again.
        /// </summary>
        private Rect PhysicalWorkArea()
        {
            Native.MONITORINFO info;
            if (TryWorkArea(out info))
            {
                return new Rect(info.rcWork.Left, info.rcWork.Top,
                    info.rcWork.Right - info.rcWork.Left, info.rcWork.Bottom - info.rcWork.Top);
            }
            double scale = DpiScale();
            Rect dip = SystemParameters.WorkArea;
            return new Rect(dip.Left * scale, dip.Top * scale, dip.Width * scale, dip.Height * scale);
        }

        /// <summary>
        /// Resize her window to the size the page asks for, keeping the bottom-centre point (her feet)
        /// fixed.
        ///
        /// Everything is measured and computed in device pixels from GetWindowRect and applied with a
        /// single SetWindowPos. Writing Width, Height, Left and Top one after another made a layered
        /// window that hosts a WebView2 child lay out and repaint at every intermediate size — and
        /// re-anchor on a Left/Top that a native drag may have left behind — which is what looked like
        /// the window twitching. A request larger than the work area is scaled down as a whole, so she
        /// stays square instead of being squeezed on one axis and left with transparent side margins.
        /// </summary>
        private void Resize(double width, double height)
        {
            if (width < 60) width = 60;
            if (height < 60) height = 60;
            if (_hwnd == IntPtr.Zero)
            {
                Width = width;
                Height = height;
                return;
            }

            Native.RECT frame;
            if (!Native.GetWindowRect(_hwnd, out frame)) return;
            int oldWidth = frame.Right - frame.Left;
            int oldHeight = frame.Bottom - frame.Top;
            if (oldWidth <= 0 || oldHeight <= 0) return;

            double scale = DpiScale();
            int wantedWidth = (int)Math.Round(width * scale);
            int wantedHeight = (int)Math.Round(height * scale);

            // The work area is the room she really has; a window taller than it can never be placed
            // fully on screen, which is what made her look offset and cut the top of her head off.
            int workLeft = frame.Left;
            int workTop = frame.Top;
            int workRight = frame.Right;
            int workBottom = frame.Bottom;
            Native.MONITORINFO monitor;
            if (TryWorkArea(out monitor))
            {
                workLeft = monitor.rcWork.Left;
                workTop = monitor.rcWork.Top;
                workRight = monitor.rcWork.Right;
                workBottom = monitor.rcWork.Bottom;
            }
            int roomWidth = Math.Max(60, workRight - workLeft);
            int roomHeight = Math.Max(60, workBottom - workTop);
            double factor = Math.Min(1.0, Math.Min((double)roomWidth / wantedWidth, (double)roomHeight / wantedHeight));
            int newWidth = Math.Max(60, (int)Math.Round(wantedWidth * factor));
            int newHeight = Math.Max(60, (int)Math.Round(wantedHeight * factor));

            // Bottom-centre anchor in device pixels: her feet stay on the same spot while she grows.
            int left = frame.Left + (oldWidth - newWidth) / 2;
            int top = frame.Bottom - newHeight;
            // Only a size change that would push her off screen is corrected; a window the user parked
            // off screen on purpose stays where it is.
            if (!_allowOffscreen)
            {
                left = Math.Min(Math.Max(left, workLeft), Math.Max(workLeft, workRight - newWidth));
                top = Math.Min(Math.Max(top, workTop), Math.Max(workTop, workBottom - newHeight));
            }

            if (left == frame.Left && top == frame.Top && newWidth == oldWidth && newHeight == oldHeight) return;

            // The mask is a grid over the *old* frame; clipping with it after the size changed cuts
            // the wrong cells and repaints the wrong shape, so it is dropped here and rebuilt from the
            // page's next sample. Removing the region means "rectangular" for a moment, which only
            // affects touch routing, never what is drawn.
            _maskCells = null;
            _regionSignature = null;
            UpdateInput();
            PostToPage(new Dictionary<string, object> { { "t", "mask-reset" } });

            Native.SetWindowPos(_hwnd, IntPtr.Zero, left, top, newWidth, newHeight,
                Native.SWP_NOZORDER | Native.SWP_NOACTIVATE);

            // The bubbles are separate windows anchored to her frame, so they follow the new size now.
            LayoutBubbles();
            // Only worth a log line when the page asked for more than the screen can hold: a size
            // the page picked itself is applied as asked, and a drag would otherwise log every frame.
            if (factor < 1.0)
            {
                Emit("log", new Dictionary<string, object> { { "level", "info" }, { "m", string.Format(
                    "resize {0:F0}x{1:F0} clamped to {2}x{3} (work {4}x{5}, dpi {6:F2})",
                    width, height, newWidth, newHeight, roomWidth, roomHeight, scale) } });
            }
        }

        /// <summary>
        /// Everything the page needs but cannot measure: her real window geometry, the screen room she
        /// has, and what one page pixel is worth in device pixels. `maxW`/`maxH` are the work area in
        /// the same CSS pixels the page draws in — the ceiling its size slider has to stop at.
        /// </summary>
        private Dictionary<string, object> HostInfo()
        {
            double scale = DpiScale();
            double width = Width;
            double height = Height;
            double left = Left;
            double top = Top;
            Native.RECT frame;
            if (_hwnd != IntPtr.Zero && Native.GetWindowRect(_hwnd, out frame))
            {
                // Native moves (drag, resize) are the truth; the DIP properties only approximate them.
                width = (frame.Right - frame.Left) / scale;
                height = (frame.Bottom - frame.Top) / scale;
                left = frame.Left / scale;
                top = frame.Top / scale;
            }
            double roomWidth;
            double roomHeight;
            Native.MONITORINFO monitor;
            if (TryWorkArea(out monitor))
            {
                roomWidth = (monitor.rcWork.Right - monitor.rcWork.Left) / scale;
                roomHeight = (monitor.rcWork.Bottom - monitor.rcWork.Top) / scale;
            }
            else
            {
                Rect work = SystemParameters.WorkArea;
                roomWidth = work.Width;
                roomHeight = work.Height;
            }
            return new Dictionary<string, object>
            {
                { "t", "host-info" },
                { "w", Math.Round(width, 1) }, { "h", Math.Round(height, 1) },
                { "x", Math.Round(left, 1) }, { "y", Math.Round(top, 1) },
                { "maxW", Math.Floor(roomWidth) }, { "maxH", Math.Floor(roomHeight) },
                { "dpi", Math.Round(scale, 3) },
                { "web", _web.ActualWidth + "x" + _web.ActualHeight }
            };
        }

        private void SetInteractive(bool interactive)
        {
            _interactive = interactive;
            UpdateInput();
            ApplyExtendedStyles();
            if (interactive && _hwnd != IntPtr.Zero)
            {
                Activate();
                Native.SetForegroundWindow(_hwnd);
            }
        }

        private void SetClickThrough(bool enabled)
        {
            _clickThrough = enabled;
            UpdateInput();
            RefreshRouting();
        }

        private void RefreshRouting()
        {
            bool enabled = _clickThrough;
            if (_hwnd == IntPtr.Zero) return;
            ApplyExtendedStyles();
            Native.EnumChildWindows(_hwnd, delegate(IntPtr child, IntPtr param)
            {
                int style = Native.GetWindowLong(child, Native.GWL_EXSTYLE);
                Native.SetWindowLong(child, Native.GWL_EXSTYLE, enabled ? (style | Native.WS_EX_TRANSPARENT) : (style & ~Native.WS_EX_TRANSPARENT));
                return true;
            }, IntPtr.Zero);
        }

        private void SetTopmost(bool topmost)
        {
            _topmost = topmost;
            Topmost = topmost;
            if (_input != null) _input.Topmost = topmost;
        }

        // ---- speech (Windows SAPI) ---------------------------------------------

        private SpeechSynthesizer EnsureSynth()
        {
            if (_synth != null) return _synth;
            _synth = new SpeechSynthesizer();
            _synth.SetOutputToDefaultAudioDevice();
            _synth.SpeakStarted += OnSpeakStarted;
            _synth.SpeakCompleted += OnSpeakCompleted;
            return _synth;
        }

        private void Speak(string id, string text, string voice, double rate, double volume)
        {
            if (string.IsNullOrEmpty(text)) return;
            SpeechSynthesizer synth = EnsureSynth();
            if (!string.IsNullOrEmpty(voice))
            {
                try { synth.SelectVoice(voice); }
                catch (Exception ex)
                {
                    Emit("log", new Dictionary<string, object> { { "level", "warn" }, { "m", "voice unavailable: " + ex.Message } });
                }
            }
            synth.Rate = Clamp((int)Math.Round((rate - 1.0) * 10.0), -10, 10);
            synth.Volume = Clamp((int)Math.Round(volume * 100.0), 0, 100);
            synth.SpeakAsyncCancelAll();
            var prompt = new Prompt(text);
            lock (_speechIds) _speechIds[prompt] = id;
            synth.SpeakAsync(prompt);
            if (_audioMuted) { try { synth.Pause(); } catch { } }
        }

        private void StopSpeech()
        {
            if (_synth == null) return;
            _synth.SpeakAsyncCancelAll();
        }

        // Clip playback through this process: OBS window/application audio capture keys off
        // the window's process, so the page lets PetHost.exe play the decoded WAV instead.
        private void PlayAudio(string id, string file)
        {
            if (string.IsNullOrEmpty(id) || string.IsNullOrEmpty(file)) return;
            StopAudio();
            string path;
            try
            {
                path = Path.GetFullPath(file);
                if (!File.Exists(path)) throw new FileNotFoundException("audio file missing", path);
            }
            catch (Exception ex)
            {
                Emit("log", new Dictionary<string, object> { { "level", "warn" }, { "m", "host clip rejected: " + ex.Message } });
                PostToPage(new Dictionary<string, object> { { "t", "speech-end" }, { "id", id }, { "ok", false }, { "error", ex.Message } });
                return;
            }
            // Decoded WAV PCM is queued on waveOut just like the streaming path, so pause/resume
            // (mute while the user is dictating) works for whole clips too, and speech-start is
            // reported as soon as the clip actually begins.
            byte[] pcm;
            int rate;
            int channels;
            if (TryReadWavPcm(path, out pcm, out rate, out channels))
            {
                AudioStreamOpen(id, rate, channels);
                if (_waveOut == IntPtr.Zero) { DeleteClipFileAsync(path); return; }
                for (int off = 0; off < pcm.Length; off += 4096)
                {
                    int len = Math.Min(4096, pcm.Length - off);
                    byte[] part = new byte[len];
                    Buffer.BlockCopy(pcm, off, part, 0, len);
                    AudioStreamChunk(id, Convert.ToBase64String(part));
                }
                AudioStreamEnd(id);
                DeleteClipFileAsync(path);
                Emit("log", new Dictionary<string, object> { { "level", "info" }, { "m", "host clip (waveOut) id=" + id + " ms=" + (int)(pcm.Length * 1000.0 / (rate * channels * 2.0)) } });
                return;
            }
            double clipDurationMs = WavDurationMs(path);
            if (clipDurationMs <= 0)
            {
                Emit("log", new Dictionary<string, object> { { "level", "warn" }, { "m", "host clip rejected: unsupported audio format" } });
                PostToPage(new Dictionary<string, object> { { "t", "speech-end" }, { "id", id }, { "ok", false }, { "error", "unsupported audio format" } });
                return;
            }
            var token = new object();
            double durationMs = clipDurationMs;
            if (durationMs <= 0) durationMs = 1000;
            System.Threading.Timer timer;
            lock (_audioLock)
            {
                _clipId = id;
                _clipFile = path;
                _clipToken = token;
                _clipPlayer = new System.Media.SoundPlayer();
                _clipPlayer.SoundLocation = path;
                _clipPlayer.Play();
                timer = new System.Threading.Timer(delegate(object state) { FinishClip(token, true, null); }, null, TimeSpan.FromMilliseconds(durationMs + 250), Timeout.InfiniteTimeSpan);
                _clipTimer = timer;
            }
            Emit("speech-start", new Dictionary<string, object> { { "id", id } });
            PostToPage(new Dictionary<string, object> { { "t", "speech-start" }, { "id", id } });
        }

        /// <summary>Read 16-bit PCM from a WAV file. Returns false for other formats (SoundPlayer fallback).</summary>
        private static bool TryReadWavPcm(string path, out byte[] pcm, out int rate, out int channels)
        {
            pcm = null;
            rate = 0;
            channels = 0;
            try
            {
                byte[] all = File.ReadAllBytes(path);
                if (all.Length < 44) return false;
                if (Encoding.ASCII.GetString(all, 0, 4) != "RIFF" || Encoding.ASCII.GetString(all, 8, 4) != "WAVE") return false;
                int pos = 12;
                int bits = 0;
                int dataOffset = -1;
                int dataLength = 0;
                while (pos + 8 <= all.Length)
                {
                    string chunk = Encoding.ASCII.GetString(all, pos, 4);
                    int size = BitConverter.ToInt32(all, pos + 4);
                    int body = pos + 8;
                    if (size < 0) break;
                    if (chunk == "fmt ")
                    {
                        int format = BitConverter.ToInt16(all, body);
                        if (format != 1) return false;
                        channels = BitConverter.ToInt16(all, body + 2);
                        rate = BitConverter.ToInt32(all, body + 4);
                        bits = BitConverter.ToInt16(all, body + 14);
                    }
                    else if (chunk == "data")
                    {
                        dataOffset = body;
                        dataLength = Math.Min(size, all.Length - body);
                        break;
                    }
                    pos = body + size + (size & 1);
                }
                if (bits != 16 || channels < 1 || channels > 2 || rate < 8000 || rate > 96000 || dataOffset < 0 || dataLength <= 0) return false;
                pcm = new byte[dataLength & ~1];
                Buffer.BlockCopy(all, dataOffset, pcm, 0, pcm.Length);
                return pcm.Length > 0;
            }
            catch { return false; }
        }

        private static double WavDurationMs(string path)
        {
            try
            {
                using (var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
                using (var reader = new BinaryReader(stream))
                {
                    if (reader.ReadInt32() != 0x46464952) return 0;
                    reader.ReadInt32();
                    if (reader.ReadInt32() != 0x45564157) return 0;
                    int channels = 0, rate = 0, bits = 0;
                    long dataBytes = 0;
                    while (stream.Position + 8 <= stream.Length)
                    {
                        string chunk = Encoding.ASCII.GetString(reader.ReadBytes(4));
                        int size = reader.ReadInt32();
                        if (size < 0) break;
                        if (chunk == "fmt ")
                        {
                            reader.ReadBytes(2);
                            channels = reader.ReadInt16();
                            rate = reader.ReadInt32();
                            reader.ReadBytes(6);
                            bits = reader.ReadInt16();
                            if (size > 16) reader.ReadBytes(size - 16);
                        }
                        else if (chunk == "data")
                        {
                            dataBytes = size;
                            break;
                        }
                        else
                        {
                            stream.Seek(size, SeekOrigin.Current);
                        }
                        if ((size & 1) == 1) stream.Seek(1, SeekOrigin.Current);
                    }
                    if (channels <= 0 || rate <= 0 || bits <= 0 || dataBytes <= 0) return 0;
                    return dataBytes * 1000.0 / (rate * channels * (bits / 8.0));
                }
            }
            catch { return 0; }
        }

        private void FinishClip(object token, bool ok, string error)
        {
            string id;
            string file;
            System.Media.SoundPlayer player;
            System.Threading.Timer timer;
            lock (_audioLock)
            {
                if (_clipToken != token) return;
                id = _clipId;
                file = _clipFile;
                player = _clipPlayer;
                timer = _clipTimer;
                _clipId = null;
                _clipFile = null;
                _clipPlayer = null;
                _clipToken = null;
                _clipTimer = null;
            }
            try { if (player != null) player.Stop(); } catch { }
            try { if (timer != null) timer.Dispose(); } catch { }
            if (file != null) DeleteClipFileAsync(file);
            if (string.IsNullOrEmpty(id)) return;
            Emit("speech-end", new Dictionary<string, object> { { "id", id }, { "ok", ok }, { "error", error } });
            PostToPage(new Dictionary<string, object> { { "t", "speech-end" }, { "id", id }, { "ok", ok }, { "error", error } });
        }

        private void StopAudio()
        {
            object token;
            lock (_audioLock) token = _clipToken;
            if (token != null) FinishClip(token, false, "stopped");
            if (_waveOut != IntPtr.Zero) FinishWave(false, "stopped");
        }

        /// <summary>Pause/resume her current playback (voice input: keep her quiet while the user talks).</summary>
        private void SetAudioMuted(bool muted)
        {
            _audioMuted = muted;
            if (_synth != null)
            {
                try { if (muted) _synth.Pause(); else _synth.Resume(); } catch { }
            }
            if (_waveOut != IntPtr.Zero)
            {
                try { if (muted) Native.waveOutPause(_waveOut); else Native.waveOutRestart(_waveOut); } catch { }
            }
        }

        // ---- streaming PCM playback (winmm waveOut) ---------------------------
        // The page feeds PCM16 chunks as they arrive from MiniMax; each chunk is queued
        // on waveOut so audio starts before the whole clip has been synthesized. Playback
        // happens in PetHost.exe, which is the process OBS window capture records.

        private void AudioStreamOpen(string id, double rate, double channels)
        {
            if (string.IsNullOrEmpty(id)) return;
            StopAudio();
            int ch = (int)Math.Round(channels);
            if (ch < 1 || ch > 2) ch = 1;
            int hz = (int)Math.Round(rate);
            if (hz < 8000 || hz > 96000) hz = 32000;
            var fmt = new Native.WAVEFORMATEX();
            fmt.wFormatTag = 1;
            fmt.nChannels = (ushort)ch;
            fmt.nSamplesPerSec = (uint)hz;
            fmt.wBitsPerSample = 16;
            fmt.nBlockAlign = (ushort)(ch * 2);
            fmt.nAvgBytesPerSec = (uint)(hz * ch * 2);
            fmt.cbSize = 0;
            IntPtr handle;
            int mmr = Native.waveOutOpen(out handle, new IntPtr(-1), ref fmt, null, IntPtr.Zero, 0);
            if (mmr != 0)
            {
                Emit("log", new Dictionary<string, object> { { "level", "warn" }, { "m", "waveOutOpen failed: " + mmr } });
                PostToPage(new Dictionary<string, object> { { "t", "speech-end" }, { "id", id }, { "ok", false }, { "error", "waveOutOpen " + mmr } });
                return;
            }
            _waveOut = handle;
            _waveId = id;
            _waveEnded = false;
            _waveStarted = false;
            _waveBuffers.Clear();
            _waveTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(40) };
            _waveTimer.Tick += delegate { CheckWaveBuffers(); };
            _waveTimer.Start();
            if (_audioMuted) { try { Native.waveOutPause(handle); } catch { } }
        }

        private void AudioStreamChunk(string id, string base64)
        {
            if (_waveOut == IntPtr.Zero || id != _waveId || string.IsNullOrEmpty(base64)) return;
            byte[] pcm;
            try { pcm = Convert.FromBase64String(base64); }
            catch { return; }
            int length = pcm.Length & ~1;
            if (length <= 0) return;
            IntPtr data = Marshal.AllocHGlobal(length);
            Marshal.Copy(pcm, 0, data, length);
            var hdr = new Native.WAVEHDR();
            hdr.lpData = data;
            hdr.dwBufferLength = (uint)length;
            int hdrSize = Marshal.SizeOf(typeof(Native.WAVEHDR));
            IntPtr hdrPtr = Marshal.AllocHGlobal(hdrSize);
            Marshal.StructureToPtr(hdr, hdrPtr, false);
            int r = Native.waveOutPrepareHeader(_waveOut, hdrPtr, hdrSize);
            if (r == 0) r = Native.waveOutWrite(_waveOut, hdrPtr, hdrSize);
            if (r != 0)
            {
                try { Native.waveOutUnprepareHeader(_waveOut, hdrPtr, hdrSize); } catch { }
                Marshal.FreeHGlobal(data);
                Marshal.FreeHGlobal(hdrPtr);
                return;
            }
            _waveBuffers.Add(new WaveBuffer { Data = data, Header = hdrPtr });
            if (!_waveStarted)
            {
                _waveStarted = true;
                Emit("speech-start", new Dictionary<string, object> { { "id", id } });
                PostToPage(new Dictionary<string, object> { { "t", "speech-start" }, { "id", id } });
            }
        }

        private void AudioStreamEnd(string id)
        {
            if (_waveOut == IntPtr.Zero || id != _waveId) return;
            _waveEnded = true;
            CheckWaveBuffers();
        }

        private void CheckWaveBuffers()
        {
            if (_waveOut == IntPtr.Zero) return;
            int hdrSize = Marshal.SizeOf(typeof(Native.WAVEHDR));
            for (int i = _waveBuffers.Count - 1; i >= 0; i--)
            {
                WaveBuffer buffer = _waveBuffers[i];
                Native.WAVEHDR hdr = (Native.WAVEHDR)Marshal.PtrToStructure(buffer.Header, typeof(Native.WAVEHDR));
                if ((hdr.dwFlags & Native.WHDR_DONE) == 0) continue;
                try { Native.waveOutUnprepareHeader(_waveOut, buffer.Header, hdrSize); } catch { }
                Marshal.FreeHGlobal(buffer.Data);
                Marshal.FreeHGlobal(buffer.Header);
                _waveBuffers.RemoveAt(i);
            }
            if (_waveEnded && _waveBuffers.Count == 0) FinishWave(true, null);
        }

        private void FinishWave(bool ok, string error)
        {
            IntPtr handle = _waveOut;
            string id = _waveId;
            if (handle == IntPtr.Zero) return;
            _waveOut = IntPtr.Zero;
            _waveId = null;
            _waveEnded = false;
            _waveStarted = false;
            if (_waveTimer != null)
            {
                try { _waveTimer.Stop(); } catch { }
                _waveTimer = null;
            }
            int hdrSize = Marshal.SizeOf(typeof(Native.WAVEHDR));
            try { Native.waveOutReset(handle); } catch { }
            foreach (WaveBuffer buffer in _waveBuffers)
            {
                try { Native.waveOutUnprepareHeader(handle, buffer.Header, hdrSize); } catch { }
                Marshal.FreeHGlobal(buffer.Data);
                Marshal.FreeHGlobal(buffer.Header);
            }
            _waveBuffers.Clear();
            try { Native.waveOutClose(handle); } catch { }
            if (string.IsNullOrEmpty(id)) return;
            Emit("speech-end", new Dictionary<string, object> { { "id", id }, { "ok", ok }, { "error", error } });
            PostToPage(new Dictionary<string, object> { { "t", "speech-end" }, { "id", id }, { "ok", ok }, { "error", error } });
        }

        private static void DeleteClipFileAsync(string file)
        {
            var thread = new Thread(delegate()
            {
                for (int attempt = 0; attempt < 20; attempt++)
                {
                    try { File.Delete(file); return; }
                    catch { Thread.Sleep(100); }
                }
            });
            thread.IsBackground = true;
            thread.Start();
        }

        private void OnSpeakStarted(object sender, SpeakStartedEventArgs e)
        {
            string id = SpeechIdOf(e.Prompt, false);
            if (id == null) return;
            Emit("speech-start", new Dictionary<string, object> { { "id", id } });
            PostToPage(new Dictionary<string, object> { { "t", "speech-start" }, { "id", id } });
        }

        private void OnSpeakCompleted(object sender, SpeakCompletedEventArgs e)
        {
            string id = SpeechIdOf(e.Prompt, e is SpeakCompletedEventArgs);
            if (id == null) return;
            bool ok = !e.Cancelled && e.Error == null;
            string error = e.Error != null ? e.Error.Message : null;
            Emit("speech-end", new Dictionary<string, object> { { "id", id }, { "ok", ok }, { "error", error } });
            PostToPage(new Dictionary<string, object> { { "t", "speech-end" }, { "id", id }, { "ok", ok }, { "error", error } });
        }

        private string SpeechIdOf(Prompt prompt, bool completed)
        {
            if (prompt == null) return null;
            lock (_speechIds)
            {
                string id;
                if (_speechIds.TryGetValue(prompt, out id))
                {
                    if (completed) _speechIds.Remove(prompt);
                    return id;
                }
            }
            return null;
        }

        private List<Dictionary<string, object>> CollectVoices()
        {
            var voices = new List<Dictionary<string, object>>();
            try
            {
                foreach (InstalledVoice installed in EnsureSynth().GetInstalledVoices())
                {
                    if (!installed.Enabled) continue;
                    VoiceInfo info = installed.VoiceInfo;
                    voices.Add(new Dictionary<string, object>
                    {
                        { "name", info.Name },
                        { "culture", info.Culture == null ? "" : info.Culture.Name },
                        { "gender", info.Gender.ToString() },
                        { "description", info.Description }
                    });
                }
            }
            catch (Exception ex)
            {
                Emit("log", new Dictionary<string, object> { { "level", "warn" }, { "m", "voice list failed: " + ex.Message } });
            }
            return voices;
        }

        // ---- native dialogs and links ------------------------------------------

        private void PickFolder(string id, string title)
        {
            bool previous = _interactive;
            string path = null;
            string error = null;
            try
            {
                SetInteractive(true);
                using (var dialog = new System.Windows.Forms.FolderBrowserDialog())
                {
                    dialog.Description = string.IsNullOrEmpty(title) ? "Select a folder" : title;
                    dialog.ShowNewFolderButton = false;
                    if (dialog.ShowDialog(new Win32Owner(_hwnd)) == System.Windows.Forms.DialogResult.OK) path = dialog.SelectedPath;
                }
            }
            catch (Exception ex)
            {
                error = ex.Message;
            }
            finally
            {
                SetInteractive(previous);
            }
            PostToPage(new Dictionary<string, object> { { "t", "folder" }, { "id", id }, { "path", path }, { "error", error } });
            Emit("folder", new Dictionary<string, object> { { "id", id }, { "path", path } });
        }

        private void OpenUrl(string url)
        {
            Uri uri;
            if (!Uri.TryCreate(url, UriKind.Absolute, out uri) || (uri.Scheme != "http" && uri.Scheme != "https")) return;
            try { Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true }); }
            catch (Exception ex)
            {
                Emit("log", new Dictionary<string, object> { { "level", "warn" }, { "m", "open url failed: " + ex.Message } });
            }
        }

        // ---- messaging ---------------------------------------------------------

        private void OnWebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            string raw;
            try { raw = e.TryGetWebMessageAsString(); }
            catch { raw = e.WebMessageAsJson; }
            if (string.IsNullOrEmpty(raw)) return;
            Dictionary<string, object> message = Parse(raw);
            if (message == null) return;
            try
            {
                HandlePageMessage(message);
            }
            catch (Exception ex)
            {
                Emit("log", new Dictionary<string, object> { { "level", "error" }, { "m", "page message failed: " + ex.Message } });
            }
        }

        private void HandlePageMessage(Dictionary<string, object> message)
        {
            switch (GetString(message, "t"))
            {
                case "hit":
                {
                    var regions = new List<double[]>();
                    var list = GetValue(message, "r") as IList;
                    if (list != null)
                    {
                        foreach (object item in list)
                        {
                            var region = item as IList;
                            if (region == null || region.Count < 4) continue;
                            regions.Add(new[]
                            {
                                ToDouble(region[0], 0), ToDouble(region[1], 0), ToDouble(region[2], 0), ToDouble(region[3], 0),
                                region.Count > 4 ? ToDouble(region[4], 0) : 0
                            });
                        }
                    }
                    SetHitRegions(regions);
                    break;
                }
                case "move":
                    MoveTo(GetDouble(message, "x", Left), GetDouble(message, "y", Top));
                    break;
                case "voice-level":
                    SetVoiceLevel(GetDouble(message, "v", 0));
                    break;
                case "open-settings": OpenSettings(); break;
                case "open-history": OpenHistory(); break;
                case "history-data":
                case "history-entry":
                    if (_historyWeb != null && _historyWeb.CoreWebView2 != null)
                        _historyWeb.CoreWebView2.PostWebMessageAsJson(Serializer.Serialize(message));
                    break;
                case "drag-start":
                    StartDrag(message);
                    break;
                case "cursor-query":
                    // The gaze loop asks for the pointer so a still mouse keeps being reported.
                    ReportCursor(true);
                    break;
                case "bubble":
                    ShowBubble(message);
                    break;
                case "drag-move":
                    MoveTouch(GetDouble(message, "x", 0), GetDouble(message, "y", 0));
                    break;
                case "mask":
                    _maskCells = GetString(message, "cells") ?? string.Empty;
                    _maskCols = (int)GetDouble(message, "cols", 0);
                    _maskRows = (int)GetDouble(message, "rows", 0);
                    _maskX = GetDouble(message, "x", 0);
                    _maskY = GetDouble(message, "y", 0);
                    _maskW = GetDouble(message, "w", 0);
                    _maskH = GetDouble(message, "h", 0);
                    ApplyWindowRegion();
                    break;
                case "touch-mask":
                    SetTouchMask(GetBool(message, "v", true));
                    break;
                case "drag-end":
                    if (_touchDrag) { EndDrag(); break; }
                    Emit("moved", new Dictionary<string, object> { { "x", GetDouble(message, "x", Left) }, { "y", GetDouble(message, "y", Top) } });
                    break;
                case "resize":
                    Emit("log", new Dictionary<string, object> { { "level", "info" }, { "m", string.Format("resize asked {0}x{1} (now {2}x{3})", GetDouble(message, "w", 0), GetDouble(message, "h", 0), Width, Height) } });
                    Resize(GetDouble(message, "w", Width), GetDouble(message, "h", Height));
                    break;
                case "viewport":
                    break;
                case "host-info":
                    var info = HostInfo();
                    PostToPage(info);
                    Emit("host-info", info);
                    break;
                case "painted":
                    Reveal();
                    break;
                case "focus":
                    SetInteractive(GetBool(message, "v", false));
                    break;
                case "contextmenu":
                    if (_web.CoreWebView2 != null) _web.CoreWebView2.Settings.AreDefaultContextMenusEnabled = GetBool(message, "v", false);
                    break;
                case "speak":
                    Speak(GetString(message, "id"), GetString(message, "text"), GetString(message, "voice"),
                        GetDouble(message, "rate", 1), GetDouble(message, "volume", 0.8));
                    break;
                case "stop-speech":
                    StopSpeech();
                    StopAudio();
                    break;
                case "play-audio":
                    PlayAudio(GetString(message, "id"), GetString(message, "file"));
                    break;
                case "stop-audio":
                    StopAudio();
                    break;
                case "mute-audio":
                    SetAudioMuted(GetBool(message, "v", false));
                    break;
                case "audio-stream-open":
                    AudioStreamOpen(GetString(message, "id"), GetDouble(message, "rate", 32000), GetDouble(message, "channels", 1));
                    break;
                case "audio-stream-chunk":
                    AudioStreamChunk(GetString(message, "id"), GetString(message, "pcm"));
                    break;
                case "audio-stream-end":
                    AudioStreamEnd(GetString(message, "id"));
                    break;
                case "voices":
                    PostToPage(new Dictionary<string, object> { { "t", "voices" }, { "v", CollectVoices() } });
                    break;
                case "pick-folder":
                    PickFolder(GetString(message, "id"), GetString(message, "title"));
                    break;
                case "open-url":
                    OpenUrl(GetString(message, "url"));
                    break;
                case "copy":
                    // Fallback for the OBS overlay address when the page's clipboard API is unavailable.
                    bool copied = TrySetClipboardText(GetString(message, "text") ?? string.Empty);
                    PostToPage(new Dictionary<string, object> { { "t", "copy-result" }, { "id", GetString(message, "id") }, { "ok", copied } });
                    break;
                case "hide":
                    Hide();
                    break;
                case "quit":
                    Close();
                    break;
                case "log":
                    Emit("log", new Dictionary<string, object> { { "level", GetString(message, "level") }, { "m", GetString(message, "m") } });
                    break;
            }
        }

        private void HandleHostMessage(Dictionary<string, object> message)
        {
            switch (GetString(message, "t"))
            {
                case "quit":
                    Close();
                    break;
                case "show":
                    Show();
                    if (_topmost) Native.SetWindowPos(_hwnd, Native.HWND_TOPMOST, 0, 0, 0, 0, Native.SWP_NOMOVE | Native.SWP_NOSIZE | Native.SWP_NOACTIVATE);
                    if (_speechBubble != null) _speechBubble.RaiseAbove();
                    if (_voiceBubble != null) _voiceBubble.RaiseAbove();
                    break;
                case "hide":
                    Hide();
                    if (_speechBubble != null) _speechBubble.Hide();
                    if (_voiceBubble != null) _voiceBubble.Hide();
                    break;
                case "topmost":
                    SetTopmost(GetBool(message, "v", true));
                    break;
                case "clickthrough":
                    SetClickThrough(GetBool(message, "v", false));
                    break;
                case "offscreen":
                    _allowOffscreen = GetBool(message, "v", false);
                    break;
                case "obsCapture":
                    _obsCapture = GetBool(message, "v", false);
                    ApplyExtendedStyles();
                    break;
                case "focus":
                    SetInteractive(GetBool(message, "v", false));
                    break;
                case "voices":
                    Emit("voices", new Dictionary<string, object> { { "v", CollectVoices() } });
                    break;
                case "move":
                    MoveTo(GetDouble(message, "x", Left), GetDouble(message, "y", Top));
                    break;
                case "reset":
                    Rect work = SystemParameters.WorkArea;
                    MoveTo(Math.Max(work.Left, work.Right - Width - 24), Math.Max(work.Top, work.Bottom - Height - 24));
                    break;
                case "bounds":
                {
                    double width = GetDouble(message, "w", Width);
                    double height = GetDouble(message, "h", Height);
                    Width = width;
                    Height = height;
                    MoveTo(GetDouble(message, "x", Left), GetDouble(message, "y", Top));
                    break;
                }
                case "play-audio":
                    PlayAudio(GetString(message, "id"), GetString(message, "file"));
                    break;
                case "stop-audio":
                    StopAudio();
                    break;
            }
        }

        internal void StartStdinReader()
        {
            var reader = new Thread(delegate()
            {
                try
                {
                    var input = new StreamReader(Console.OpenStandardInput(), Utf8);
                    string line;
                    while ((line = input.ReadLine()) != null)
                    {
                        if (line.Length == 0) continue;
                        Dictionary<string, object> message = Parse(line);
                        if (message == null) continue;
                        Dispatcher.BeginInvoke((Action)delegate() { HandleHostMessage(message); });
                    }
                }
                catch { }
                // stdin closed: the plugin is gone, so the pet window must go too.
                try { Dispatcher.BeginInvoke((Action)delegate() { Close(); }); } catch { }
            });
            reader.IsBackground = true;
            reader.Start();
        }

        private void PostToPage(Dictionary<string, object> payload)
        {
            if (!Dispatcher.CheckAccess())
            {
                if (!Dispatcher.HasShutdownStarted) Dispatcher.BeginInvoke((Action)(() => PostToPage(payload)));
                return;
            }
            try
            {
                string type = GetString(payload, "t");
                if (_settingsWeb != null && (type == "folder" || type == "copy-result" || (_settingsSpeech && (type == "speech-end" || type == "speech-start"))))
                {
                    _settingsWeb.CoreWebView2.PostWebMessageAsJson(Serializer.Serialize(payload));
                    if (type == "speech-end") _settingsSpeech = false;
                }
                else if (_web.CoreWebView2 != null) _web.CoreWebView2.PostWebMessageAsJson(Serializer.Serialize(payload));
            }
            catch { }
        }

        private static bool TrySetClipboardText(string text)
        {
            // Another process may briefly hold the clipboard open (e.g. a clipboard manager); retry a few times.
            for (int attempt = 0; attempt < 4; attempt++)
            {
                try { Clipboard.SetText(text); return true; }
                catch (ExternalException) { if (attempt < 3) Thread.Sleep(30); }
                catch { return false; }
            }
            return false;
        }

        private static void Emit(string type, Dictionary<string, object> extra)
        {
            var payload = new Dictionary<string, object> { { "t", type } };
            if (extra != null)
            {
                foreach (KeyValuePair<string, object> entry in extra) payload[entry.Key] = entry.Value;
            }
            string line = "@pet " + Serializer.Serialize(payload) + "\n";
            byte[] bytes = Utf8.GetBytes(line);
            lock (OutputLock)
            {
                try
                {
                    StandardOutput.Write(bytes, 0, bytes.Length);
                    StandardOutput.Flush();
                }
                catch { }
            }
        }

        // ---- small helpers -----------------------------------------------------

        private static Dictionary<string, object> Parse(string json)
        {
            try { return Serializer.Deserialize<Dictionary<string, object>>(json); }
            catch { return null; }
        }

        private static object GetValue(Dictionary<string, object> message, string key)
        {
            object value;
            return message.TryGetValue(key, out value) ? value : null;
        }

        private static string GetString(Dictionary<string, object> message, string key)
        {
            object value = GetValue(message, key);
            return value == null ? "" : Convert.ToString(value, CultureInfo.InvariantCulture);
        }

        private static double GetDouble(Dictionary<string, object> message, string key, double fallback)
        {
            return ToDouble(GetValue(message, key), fallback);
        }

        private static bool GetBool(Dictionary<string, object> message, string key, bool fallback)
        {
            object value = GetValue(message, key);
            if (value is bool) return (bool)value;
            if (value == null) return fallback;
            string text = Convert.ToString(value, CultureInfo.InvariantCulture);
            if (text == "true" || text == "1") return true;
            if (text == "false" || text == "0") return false;
            return fallback;
        }

        private static double ToDouble(object value, double fallback)
        {
            if (value == null) return fallback;
            try
            {
                double parsed = Convert.ToDouble(value, CultureInfo.InvariantCulture);
                return double.IsNaN(parsed) || double.IsInfinity(parsed) ? fallback : parsed;
            }
            catch { return fallback; }
        }

        private static int Clamp(int value, int min, int max)
        {
            if (value < min) return min;
            if (value > max) return max;
            return value;
        }

        private sealed class Win32Owner : System.Windows.Forms.IWin32Window
        {
            private readonly IntPtr _handle;
            public Win32Owner(IntPtr handle) { _handle = handle; }
            public IntPtr Handle { get { return _handle; } }
        }
    }

    public static class Program
    {
        [STAThread]
        public static int Main(string[] args)
        {
            if (args != null && args.Length >= 1 && args[0] == "--unzip")
            {
                return args.Length >= 3 ? Unzip(args[1], args[2]) : 2;
            }
            Options options = Options.Parse(args);
            if (options == null)
            {
                Console.Error.WriteLine("usage: PetHost --url <url> --data <dir> [--x N --y N] [--w N --h N] [--topmost 1] [--clickthrough 0] [--obs-capture 0] [--devtools 0]");
                return 2;
            }
            var app = new Application { ShutdownMode = ShutdownMode.OnMainWindowClose };
            app.DispatcherUnhandledException += delegate(object sender, DispatcherUnhandledExceptionEventArgs e)
            {
                e.Handled = true;
                try { Console.Error.WriteLine("pet host crashed: " + e.Exception); } catch { }
                app.Shutdown(1);
            };
            var window = new PetWindow(options);
            window.StartStdinReader();
            return app.Run(window);
        }

        /// <summary>Extract a zip archive, skipping entries that would escape the destination.</summary>
        private static int Unzip(string source, string destination)
        {
            try
            {
                string root = Path.GetFullPath(destination);
                if (!root.EndsWith(Path.DirectorySeparatorChar.ToString(), StringComparison.Ordinal)) root += Path.DirectorySeparatorChar;
                Directory.CreateDirectory(root);
                using (ZipArchive archive = ZipFile.OpenRead(source))
                {
                    foreach (ZipArchiveEntry entry in archive.Entries)
                    {
                        if (entry.FullName.Length == 0) continue;
                        string target = Path.GetFullPath(Path.Combine(root, entry.FullName.Replace('/', Path.DirectorySeparatorChar)));
                        if (!target.StartsWith(root, StringComparison.OrdinalIgnoreCase)) continue;
                        if (entry.FullName.EndsWith("/", StringComparison.Ordinal) || entry.Name.Length == 0)
                        {
                            Directory.CreateDirectory(target);
                            continue;
                        }
                        Directory.CreateDirectory(Path.GetDirectoryName(target));
                        using (Stream input = entry.Open())
                        using (FileStream output = File.Create(target))
                        {
                            input.CopyTo(output);
                        }
                    }
                }
                return 0;
            }
            catch (Exception ex)
            {
                try { Console.Error.WriteLine("unzip failed: " + ex.Message); } catch { }
                return 1;
            }
        }
    }
}
