using System.Diagnostics;
using System.IO;
using System.Windows;
using Microsoft.Win32;

namespace Glance.Services;

internal static class RustUpgrade
{
    internal static Stream? Installer() =>
        typeof(RustUpgrade).Assembly.GetManifestResourceStream("Glance.RustSetup.exe");

    static string? Installed()
    {
        using var key = Registry.CurrentUser.OpenSubKey(
            @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Glance Rust");
        if (key?.GetValue("InstallLocation") is not string location) return null;
        var dir = location.Trim('"');
        if (!Path.IsPathFullyQualified(dir)) return null;
        var exe = Path.Combine(dir, "glance-rust.exe");
        return File.Exists(exe) ? exe : null;
    }

    static string Install(Stream installer)
    {
        var dir = Directory.CreateTempSubdirectory("Glance-");
        var setup = Path.Combine(dir.FullName, "setup.exe");
        try
        {
            using (var file = File.Create(setup)) installer.CopyTo(file);
            using var process = Process.Start(new ProcessStartInfo(setup, "/P") { UseShellExecute = false })
                ?? throw new IOException("Could not start the Rust installer.");
            process.WaitForExit();
            if (process.ExitCode != 0) throw new IOException($"Setup exited with code {process.ExitCode}.");
            return Installed() ?? throw new IOException("Setup did not register Glance Rust.");
        }
        finally
        {
            try { File.Delete(setup); dir.Delete(); }
            catch (IOException) { }
        }
    }

    internal static ProcessStartInfo Command(string exe, string[] args)
    {
        var start = new ProcessStartInfo(exe) { UseShellExecute = false };
        if (App.CliArg(args) is { Length: > 0 } dir)
        {
            start.ArgumentList.Add("--cli");
            start.ArgumentList.Add(dir);
        }
        else if (args.Contains("--tray")) start.ArgumentList.Add("--tray");
        return start;
    }

    internal static bool Launch(string[] args)
    {
        using var installer = Installer();
        if (installer is null) return false;
        try
        {
            if (Native.IsAdmin) throw new InvalidOperationException("Restart Glance without administrator privileges.");
            var exe = Installed() ?? Install(installer);
            using var process = Process.Start(Command(exe, args))
                ?? throw new IOException("Could not open Glance Rust.");
            try { Settings.TransferRegistration(exe); }
            catch (Exception e)
            {
                MessageBox.Show($"Glance Rust started. Check startup and Explorer in Settings.\n\n{e.Message}", "Glance");
            }
            return true;
        }
        catch (Exception e)
        {
            MessageBox.Show($"Could not switch to Glance Rust. Glance 1.1.20 will open and retry on next launch.\n\n{e.Message}", "Glance");
            return false;
        }
    }
}
