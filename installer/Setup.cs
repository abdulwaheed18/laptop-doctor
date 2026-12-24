// Per-user installer. No administrator rights needed. Options: /silent  /dir=PATH  /nolaunch
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;
[assembly: AssemblyTitle("Laptop Doctor Setup")]
[assembly: AssemblyProduct("Laptop Doctor")]

static class Setup {
  const string RegKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\LaptopDoctor";
  [STAThread] static int Main(string[] args) {
    Application.EnableVisualStyles();
    var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "LaptopDoctor");
    foreach (var a in args) if (a.StartsWith("/dir=")) dir = Path.GetFullPath(a.Substring(5));
    if (args.Contains("/silent")) { try { Install(dir, false, null); if (!args.Contains("/nolaunch")) Launch(dir); return 0; } catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; } }

    var f = new Form { Text = "Laptop Doctor Setup", ClientSize = new Size(470, 235), FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, StartPosition = FormStartPosition.CenterScreen, Font = new Font("Segoe UI", 10), BackColor = Color.White, Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath), AutoScaleMode = AutoScaleMode.Dpi };
    var title = new Label { Text = "Install Laptop Doctor", Font = new Font("Segoe UI Semibold", 16), AutoSize = true, Location = new Point(22, 18) };
    var text = new Label { Text = "Installs for your Windows account only. Node.js is included.\n\nFolder: " + dir, Location = new Point(24, 60), Size = new Size(424, 82) };
    var desk = new CheckBox { Text = "Add a desktop shortcut", Checked = true, AutoSize = true, Location = new Point(26, 146) };
    var bar = new ProgressBar { Location = new Point(26, 190), Size = new Size(230, 18), Visible = false };
    var go = new Button { Text = "Install", Location = new Point(350, 183), Size = new Size(98, 34) };
    f.Controls.AddRange(new Control[] { title, text, desk, bar, go }); f.AcceptButton = go; bool done = false, working = false;
    f.FormClosing += (s, e) => { if (working) e.Cancel = true; };
    go.Click += delegate {
      if (done) { Launch(dir); f.Close(); return; }
      go.Enabled = desk.Enabled = false; bar.Visible = true; working = true; var shortcut = desk.Checked;
      var th = new Thread(delegate() {
        string err = null; try { Install(dir, shortcut, p => f.BeginInvoke((MethodInvoker)delegate { bar.Value = p; })); } catch (Exception e) { err = e.Message; }
        f.BeginInvoke((MethodInvoker)delegate { working = false; go.Enabled = true; bar.Visible = false; if (err != null) { desk.Enabled = true; MessageBox.Show(f, err, "Laptop Doctor Setup", MessageBoxButtons.OK, MessageBoxIcon.Error); } else { done = true; desk.Visible = false; title.Text = "Laptop Doctor is installed"; text.Text = "Open it any time from the Start menu. While it runs, its icon is next to the clock.\n\nTo remove it, use Windows Settings → Apps → Installed apps."; go.Text = "Open"; } });
      }); th.SetApartmentState(ApartmentState.STA); th.Start();
    };
    Application.Run(f); return 0;
  }
  static void Launch(string dir) { Process.Start(new ProcessStartInfo(Path.Combine(dir, "LaptopDoctor.exe")) { UseShellExecute = false, WorkingDirectory = dir }); }

  static void Install(string dir, bool desktop, Action<int> progress) {
    var list = Path.Combine(dir, "files.txt"); var old = new string[0];
    if (File.Exists(list)) old = File.ReadAllLines(list); else if (Directory.Exists(dir) && Directory.EnumerateFileSystemEntries(dir).Any()) throw new Exception("The folder " + dir + " already contains other files. Choose an empty folder.");
    EventWaitHandle q; if (EventWaitHandle.TryOpenExisting("LaptopDoctorQuit" + (Environment.GetEnvironmentVariable("LD_PORT") ?? "7777"), out q)) { q.Set(); Thread.Sleep(2500); }
    Directory.CreateDirectory(dir); var root = dir.TrimEnd('\\') + "\\"; var files = new List<string>();
    using (var zip = new ZipArchive(Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"), ZipArchiveMode.Read)) {
      File.WriteAllLines(list, old.Union(zip.Entries.Where(e => e.Name != "").Select(e => e.FullName.Replace('/', '\\')))); int n = 0;
      foreach (var e in zip.Entries) {
        if (e.Name == "") continue; var rel = e.FullName.Replace('/', '\\'); var full = Path.GetFullPath(root + rel); if (!full.StartsWith(root, StringComparison.OrdinalIgnoreCase)) throw new Exception("Bad file name in the installer.");
        Directory.CreateDirectory(Path.GetDirectoryName(full));
        for (int i = 0; ; i++) try { e.ExtractToFile(full, true); break; } catch (IOException) { if (i == 10) throw new Exception("Laptop Doctor is still running. Quit it from the icon next to the clock, then try again."); Thread.Sleep(500); }
        files.Add(rel); if (progress != null) progress(100 * ++n / zip.Entries.Count);
      }
    }
    foreach (var gone in old.Except(files, StringComparer.OrdinalIgnoreCase)) if (gone != "" && !gone.Contains("..") && !Path.IsPathRooted(gone)) try { File.Delete(root + gone); } catch (Exception) { }
    File.WriteAllLines(list, files);
    var exe = root + "LaptopDoctor.exe"; Shortcut(Environment.SpecialFolder.Programs, exe); if (desktop) Shortcut(Environment.SpecialFolder.DesktopDirectory, exe);
    using (var k = Registry.CurrentUser.CreateSubKey(RegKey)) {
      k.SetValue("DisplayName", "Laptop Doctor"); k.SetValue("DisplayVersion", FileVersionInfo.GetVersionInfo(exe).FileVersion); k.SetValue("Publisher", "abdulwaheed18"); k.SetValue("DisplayIcon", exe); k.SetValue("InstallLocation", dir);
      k.SetValue("UninstallString", "\"" + exe + "\" --uninstall"); k.SetValue("QuietUninstallString", "\"" + exe + "\" --uninstall --silent"); k.SetValue("URLInfoAbout", "https://github.com/abdulwaheed18/laptop-doctor");
      k.SetValue("EstimatedSize", (int)(files.Sum(x => new FileInfo(root + x).Length) / 1024), RegistryValueKind.DWord); k.SetValue("NoModify", 1, RegistryValueKind.DWord); k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
    }
  }
  static void Shortcut(Environment.SpecialFolder where, string exe) {
    var folder = Environment.GetFolderPath(where); Directory.CreateDirectory(folder); var t = Type.GetTypeFromProgID("WScript.Shell"); var sh = Activator.CreateInstance(t);
    var l = t.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, sh, new object[] { Path.Combine(folder, "Laptop Doctor.lnk") }); var lt = l.GetType();
    lt.InvokeMember("TargetPath", BindingFlags.SetProperty, null, l, new object[] { exe }); lt.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, l, new object[] { Path.GetDirectoryName(exe) }); lt.InvokeMember("Save", BindingFlags.InvokeMethod, null, l, null);
  }
}
