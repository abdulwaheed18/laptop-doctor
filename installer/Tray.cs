// Tray icon: runs the local server without a console window. "--uninstall" removes the app.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;
[assembly: System.Reflection.AssemblyTitle("Laptop Doctor")]
[assembly: System.Reflection.AssemblyProduct("Laptop Doctor")]

static class Tray {
  const string Task = "Laptop Doctor check", RegKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\LaptopDoctor";
  static readonly string Dir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
  static readonly string Port = Environment.GetEnvironmentVariable("LD_PORT") ?? "7777";
  static readonly string Url = "http://127.0.0.1:" + Port + "/";
  static bool ours, busy;

  [STAThread] static int Main(string[] args) {
    Application.EnableVisualStyles();
    if (args.Contains("--uninstall")) return Uninstall(args.Contains("--silent"));
    bool first; var open = new EventWaitHandle(false, EventResetMode.AutoReset, "LaptopDoctorOpen" + Port, out first);
    if (!first) { open.Set(); return 0; }
    var quit = new EventWaitHandle(false, EventResetMode.AutoReset, "LaptopDoctorQuit" + Port);
    var menu = new ContextMenuStrip(); var icon = new NotifyIcon { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath), Text = "Laptop Doctor", Visible = true, ContextMenuStrip = menu };
    var item = menu.Items.Add("Open Laptop Doctor"); item.Font = new Font(item.Font, FontStyle.Bold); item.Click += delegate { Open(icon); };
    menu.Items.Add(new ToolStripSeparator()); menu.Items.Add("Quit").Click += delegate { Application.Exit(); };
    icon.DoubleClick += delegate { Open(icon); }; var ui = new Control(); ui.CreateControl(); var h = ui.Handle;
    var t = new Thread(delegate() { while (true) { int i = WaitHandle.WaitAny(new WaitHandle[] { open, quit }); try { ui.BeginInvoke((MethodInvoker)delegate { if (i == 0) Open(icon); else Application.Exit(); }); } catch (InvalidOperationException) { return; } } }) { IsBackground = true }; t.Start();
    if (args.Contains("--no-open")) ThreadPool.QueueUserWorkItem(delegate { Ensure(); }); else Open(icon);
    Application.Run(); icon.Visible = false; if (ours) StopServer(); return 0;
  }
  static void Open(NotifyIcon icon) {
    if (busy) return; busy = true;
    ThreadPool.QueueUserWorkItem(delegate {
      try { if (Ensure()) Process.Start(Url); else icon.ShowBalloonTip(8000, "Laptop Doctor", "It could not start. Port " + Port + " may be used by another program.", ToolTipIcon.Error); } finally { busy = false; }
    });
  }
  static string Get(string path) { try { var r = (HttpWebRequest)WebRequest.Create(Url + path); r.Timeout = 2000; r.Proxy = null; using (var s = new StreamReader(r.GetResponse().GetResponseStream(), Encoding.UTF8)) return s.ReadToEnd(); } catch (Exception) { return ""; } }
  static bool Up() { return Get("ping").Contains("laptop-doctor"); }
  static bool Ensure() {
    if (Up()) return true;
    var p = new ProcessStartInfo(Path.Combine(Dir, "node.exe"), "\"" + Path.Combine(Dir, "app", "server.js") + "\" --no-open --tray --parent=" + Process.GetCurrentProcess().Id) { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.Combine(Dir, "app") };
    try { Process.Start(p); ours = true; } catch (Exception) { return false; }
    for (int i = 0; i < 60; i++) { if (Up()) return true; Thread.Sleep(250); } return false;
  }
  static void StopServer() {
    try {
      var token = Regex.Match(Get(""), "const TOKEN = \"([0-9a-f]+)\"").Groups[1].Value; if (token == "") return;
      var r = (HttpWebRequest)WebRequest.Create(Url + "api/action"); r.Method = "POST"; r.Timeout = 3000; r.Proxy = null; r.ContentType = "application/json"; r.Headers["X-Token"] = token;
      var b = Encoding.UTF8.GetBytes("{\"op\":\"quit\"}"); using (var s = r.GetRequestStream()) s.Write(b, 0, b.Length); r.GetResponse().Close();
    } catch (Exception) { }
  }
  static string Run(string exe, string args) { try { using (var p = Process.Start(new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true })) { var o = p.StandardOutput.ReadToEnd(); p.WaitForExit(); return o; } } catch (Exception) { return ""; } }

  // Removes only the files the installer recorded, never the whole folder blindly.
  static int Uninstall(bool silent) {
    var list = Path.Combine(Dir, "files.txt"); if (!File.Exists(list)) { if (!silent) MessageBox.Show("The list of installed files is missing, so nothing was removed.", "Laptop Doctor"); return 1; }
    if (!silent && MessageBox.Show("Remove Laptop Doctor from this PC?\n\nChanges you made with it stay as they are. Folders you moved to another drive keep working.", "Laptop Doctor", MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) return 2;
    EventWaitHandle q; if (EventWaitHandle.TryOpenExisting("LaptopDoctorQuit" + Port, out q)) { q.Set(); Thread.Sleep(2500); }
    if (Run("schtasks.exe", "/query /tn \"" + Task + "\" /xml").IndexOf(Dir, StringComparison.OrdinalIgnoreCase) >= 0) Run("schtasks.exe", "/delete /tn \"" + Task + "\" /f");
    foreach (var f in new[] { Environment.SpecialFolder.Programs, Environment.SpecialFolder.DesktopDirectory }) try { File.Delete(Path.Combine(Environment.GetFolderPath(f), "Laptop Doctor.lnk")); } catch (Exception) { }
    Registry.CurrentUser.DeleteSubKeyTree(RegKey, false); Registry.CurrentUser.DeleteSubKeyTree(@"Software\Classes\AppUserModelId\LaptopDoctor", false);
    var self = Path.GetFileName(Application.ExecutablePath); var dirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase); int failed = 0;
    foreach (var rel in File.ReadAllLines(list)) {
      if (rel == "" || rel.Contains("..") || Path.IsPathRooted(rel)) continue; var full = Path.Combine(Dir, rel);
      for (var d = Path.GetDirectoryName(full); d != null && d.Length > Dir.Length; d = Path.GetDirectoryName(d)) dirs.Add(d);
      if (rel.Equals(self, StringComparison.OrdinalIgnoreCase)) continue;
      for (int i = 0; ; i++) try { File.Delete(full); break; } catch (Exception) { if (i == 5) { failed++; break; } Thread.Sleep(500); }
    }
    File.Delete(list); foreach (var d in dirs.OrderByDescending(x => x.Length)) try { Directory.Delete(d, false); } catch (Exception) { }
    if (!silent) MessageBox.Show(failed == 0 ? "Laptop Doctor was removed." : failed + " files were in use and stay in " + Dir, "Laptop Doctor");
    // A running program can't delete itself, so a short command does it afterwards. rmdir only removes an empty folder.
    Process.Start(new ProcessStartInfo("cmd.exe", "/d /c ping -n 3 127.0.0.1 >nul & del /q \"" + Application.ExecutablePath + "\" & rmdir \"" + Dir + "\"") { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.GetTempPath() });
    return 0;
  }
}
