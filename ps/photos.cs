using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace LaptopDoctor {
  public class Photo { public string Path; public long Size, Time; public int W, H, R, G, B; public ulong X, Y; public bool Flat, Bad; public string Thumb = ""; }

  public static class Photos {
    static readonly HashSet<string> Ext = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { ".jpg", ".jpeg", ".png", ".bmp", ".gif", ".tif", ".tiff", ".webp", ".heic", ".heif" };
    static readonly HashSet<string> SkipDirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "$RECYCLE.BIN", "System Volume Information", "node_modules", ".git", "AppData" };
    const int OnlineOnly = 0x1000 | 0x40000 | 0x400000; // cloud files that would be downloaded if opened
    static readonly DateTime Epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
    static void Progress(string phase, int done, int total) { Console.WriteLine("P\t" + phase + "\t" + done + "\t" + total); Console.Out.Flush(); }

    public static void Run(string root, int limit, string cacheFile, string outFile, string thumbs) {
      int online = 0; var all = new List<Photo>(); var dirs = new Stack<string>(); dirs.Push(root);
      while (dirs.Count > 0) {
        var d = new DirectoryInfo(dirs.Pop());
        try {
          foreach (var e in d.EnumerateFileSystemInfos()) {
            var isDir = (e.Attributes & FileAttributes.Directory) != 0;
            if (isDir) { if ((e.Attributes & FileAttributes.ReparsePoint) == 0 && !SkipDirs.Contains(e.Name)) dirs.Push(e.FullName); continue; }
            if (!Ext.Contains(e.Extension)) continue;
            if (((int)e.Attributes & OnlineOnly) != 0) { online++; continue; }
            var f = (FileInfo)e; if (f.Length < 20000) continue;
            all.Add(new Photo { Path = f.FullName, Size = f.Length, Time = f.LastWriteTimeUtc.Ticks });
            if (all.Count % 500 == 0) Progress("Finding photos", all.Count, 0);
          }
        } catch (UnauthorizedAccessException) { } catch (IOException) { }
      }

      var cache = LoadCache(cacheFile); int done = 0; var gate = new object(); var opt = new ParallelOptions { MaxDegreeOfParallelism = Math.Max(1, Environment.ProcessorCount * 2 / 3) };
      Parallel.ForEach(all, opt, p => {
        Photo c;
        if (cache.TryGetValue(p.Path, out c) && c.Size == p.Size && c.Time == p.Time) { p.W = c.W; p.H = c.H; p.R = c.R; p.G = c.G; p.B = c.B; p.X = c.X; p.Y = c.Y; p.Flat = c.Flat; p.Bad = c.Bad; }
        else try { Hash(p); } catch (Exception) { p.Bad = true; }
        int n = Interlocked.Increment(ref done);
        if (n % 50 == 0) Progress("Looking at photos", n, all.Count);
        if (n % 3000 == 0) lock (gate) SaveCache(cacheFile, cache, all);
      });
      SaveCache(cacheFile, cache, all);

      Progress("Comparing", 0, 0);
      var list = all.Where(p => !p.Bad && !p.Flat).OrderByDescending(p => (long)p.W * p.H).ThenByDescending(p => p.Size).ThenBy(p => p.Time).ToArray();
      var used = new bool[list.Length]; var groups = new List<List<Photo>>();
      for (int i = 0; i < list.Length; i++) {
        if (used[i]) continue; var a = list[i]; List<Photo> g = null; double ra = (double)a.W / a.H;
        for (int k = i + 1; k < list.Length; k++) {
          if (used[k]) continue; var b = list[k];
          int dist = Bits(a.X ^ b.X); if (dist > limit) continue; dist += Bits(a.Y ^ b.Y); if (dist > limit) continue;
          if (Math.Abs(ra - (double)b.W / b.H) > 0.05 * ra) continue;
          if (Math.Abs(a.R - b.R) + Math.Abs(a.G - b.G) + Math.Abs(a.B - b.B) > 60) continue;
          if (g == null) g = new List<Photo> { a }; g.Add(b); used[k] = true;
        }
        if (g != null) groups.Add(g);
      }
      groups = groups.OrderByDescending(g => g.Skip(1).Sum(p => p.Size)).Take(500).ToList();

      var shown = groups.SelectMany(g => g).ToList(); for (int i = 0; i < shown.Count; i++) shown[i].Thumb = i + ".jpg";
      done = 0;
      Parallel.ForEach(shown, opt, p => { try { SaveThumb(p, System.IO.Path.Combine(thumbs, p.Thumb)); } catch (Exception) { p.Thumb = ""; } int n = Interlocked.Increment(ref done); if (n % 20 == 0) Progress("Making previews", n, shown.Count); });
      using (var w = new StreamWriter(outFile, false, new UTF8Encoding(false)))
        for (int g = 0; g < groups.Count; g++) foreach (var p in groups[g])
          w.WriteLine(string.Join("\t", new object[] { g, p.Path, p.Size, (long)(new DateTime(p.Time, DateTimeKind.Utc) - Epoch).TotalMilliseconds, p.W, p.H, p.Thumb }));
      Console.WriteLine("S\t" + all.Count(p => p.Bad) + "\t" + online + "\t" + all.Count); Console.WriteLine("OK");
    }

    static int Bits(ulong v) { v -= (v >> 1) & 0x5555555555555555UL; v = (v & 0x3333333333333333UL) + ((v >> 2) & 0x3333333333333333UL); return (int)((((v + (v >> 4)) & 0x0F0F0F0F0F0F0F0FUL) * 0x0101010101010101UL) >> 56); }

    static BitmapImage Load(Stream s, int w, int h) {
      s.Position = 0; var b = new BitmapImage(); b.BeginInit(); b.CacheOption = BitmapCacheOption.OnLoad; b.CreateOptions = BitmapCreateOptions.IgnoreColorProfile;
      if (w > 0) b.DecodePixelWidth = w; if (h > 0) b.DecodePixelHeight = h; b.StreamSource = s; b.EndInit(); b.Freeze(); return b;
    }
    // Brightness changes left-to-right and top-to-bottom on a 9x9 grid give a 128-bit fingerprint.
    static void Hash(Photo p) {
      using (var s = new FileStream(p.Path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, 65536)) {
        var f = BitmapDecoder.Create(s, BitmapCreateOptions.DelayCreation | BitmapCreateOptions.IgnoreColorProfile, BitmapCacheOption.None).Frames[0];
        p.W = f.PixelWidth; p.H = f.PixelHeight;
        var c = new FormatConvertedBitmap(Load(s, 36, 36), PixelFormats.Bgr24, null, 0);
        int w = c.PixelWidth, h = c.PixelHeight, st = w * 3; var px = new byte[st * h]; c.CopyPixels(px, st, 0);
        var g = new double[9, 9]; var n = new int[9, 9]; double r = 0, gr = 0, b = 0;
        for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) { int i = y * st + x * 3; b += px[i]; gr += px[i + 1]; r += px[i + 2]; int gy = y * 9 / h, gx = x * 9 / w; g[gy, gx] += .114 * px[i] + .587 * px[i + 1] + .299 * px[i + 2]; n[gy, gx]++; }
        double t = w * h; p.R = (int)(r / t); p.G = (int)(gr / t); p.B = (int)(b / t);
        double min = 255, max = 0; for (int y = 0; y < 9; y++) for (int x = 0; x < 9; x++) { g[y, x] /= n[y, x]; min = Math.Min(min, g[y, x]); max = Math.Max(max, g[y, x]); }
        p.Flat = max - min < 12;
        for (int y = 0; y < 8; y++) for (int x = 0; x < 8; x++) { if (g[y, x] > g[y, x + 1]) p.X |= 1UL << (y * 8 + x); if (g[y, x] > g[y + 1, x]) p.Y |= 1UL << (y * 8 + x); }
      }
    }
    static void SaveThumb(Photo p, string file) {
      using (var s = new FileStream(p.Path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) {
        var e = new JpegBitmapEncoder { QualityLevel = 80 }; e.Frames.Add(BitmapFrame.Create(Load(s, p.W >= p.H ? Math.Min(280, p.W) : 0, p.W >= p.H ? 0 : Math.Min(280, p.H))));
        using (var o = File.Create(file)) e.Save(o);
      }
    }
    static Dictionary<string, Photo> LoadCache(string file) {
      var d = new Dictionary<string, Photo>(StringComparer.OrdinalIgnoreCase); if (!File.Exists(file)) return d; var I = CultureInfo.InvariantCulture;
      foreach (var l in File.ReadLines(file)) { var a = l.Split('\t'); if (a.Length != 12) continue; try { d[a[0]] = new Photo { Path = a[0], Size = long.Parse(a[1], I), Time = long.Parse(a[2], I), W = int.Parse(a[3], I), H = int.Parse(a[4], I), R = int.Parse(a[5], I), G = int.Parse(a[6], I), B = int.Parse(a[7], I), X = ulong.Parse(a[8], I), Y = ulong.Parse(a[9], I), Flat = a[10] == "1", Bad = a[11] == "1" }; } catch (FormatException) { } }
      return d;
    }
    static void SaveCache(string file, Dictionary<string, Photo> old, List<Photo> now) {
      var d = new Dictionary<string, Photo>(old, StringComparer.OrdinalIgnoreCase); foreach (var p in now) if (p.W > 0) d[p.Path] = p;
      Directory.CreateDirectory(System.IO.Path.GetDirectoryName(file)); var tmp = file + ".tmp";
      using (var w = new StreamWriter(tmp, false, new UTF8Encoding(false))) foreach (var p in d.Values) w.WriteLine(string.Join("\t", new object[] { p.Path, p.Size, p.Time, p.W, p.H, p.R, p.G, p.B, p.X, p.Y, p.Flat ? 1 : 0, p.Bad ? 1 : 0 }));
      if (File.Exists(file)) File.Delete(file); File.Move(tmp, file);
    }
  }
}
