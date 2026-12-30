using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

internal static class Setup
{
    private static readonly string[] Files = { "WriterRust.exe", "README.md", "CHANGELOG.md", "CHANGELOG.en.md", "ROADMAP.md", "license.txt", "NOTICES.txt" };
    private const string Product = "Writer Rust";
    private const string UninstallKeys = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\";

    [STAThread]
    private static int Main(string[] args)
    {
        bool verify = args.Length == 1 && args[0] == "--verify";
        if (args.Length != 0 && !verify)
            return 2;
        bool chinese = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh";
        try
        {
            string version;
            using (var reader = new StreamReader(Resource("version")))
                version = reader.ReadToEnd();
            if (!Regex.IsMatch(version, @"\A[0-9]+\.[0-9]+\.[0-9]+(?:-(?:alpha|beta|rc)\.[0-9]+)?\z"))
                throw new InvalidDataException("Invalid installer version.");

            if (verify)
            {
                Verify(version);
                return 0;
            }

            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (String.IsNullOrEmpty(local))
                throw new IOException("LocalAppData is unavailable.");
            string parent = Path.Combine(local, "Programs");
            string install = Path.Combine(parent, "WriterRust");
            string target = Path.Combine(install, version);
            string prompt = chinese ? "安裝 Writer Rust 到目前使用者的程式資料夾？\n\n"
                                    : "Install Writer Rust for the current user?\n\n";
            if (MessageBox.Show(prompt + target, Product, MessageBoxButtons.OKCancel,
                                MessageBoxIcon.Question) != DialogResult.OK)
                return 0;

            string programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
            if (String.IsNullOrEmpty(programs))
                throw new IOException("The Start menu folder is unavailable.");
            using (var mutex = new Mutex(false, @"Local\WriterRustSetup-" + version))
            {
                try
                {
                    if (!mutex.WaitOne(0))
                        throw new IOException("Another setup or uninstall is running for this version.");
                }
                catch (AbandonedMutexException) { } // A previous process exited before releasing the mutex.
                try
                {
                    EnsureDirectory(local);
                    EnsureDirectory(parent);
                    EnsureDirectory(install);
                    Install(install, version);
                    RegisterInstall(install, version, programs, UninstallKeys + "WriterRust-" + version);
                }
                finally { mutex.ReleaseMutex(); }
            }
            string done = chinese ? "Writer Rust 已就緒。請從開始功能表開啟。"
                                   : "Writer Rust is ready. Open it from the Start menu.";
            MessageBox.Show(done, Product, MessageBoxButtons.OK, MessageBoxIcon.Information);
            return 0;
        }
        catch (Exception error)
        {
            if (!verify)
            {
                string failed = chinese ? "安裝未完成。\n\n" : "Setup did not complete.\n\n";
                MessageBox.Show(failed + error.Message, Product, MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            return 1;
        }
    }

    private static string ShortcutPath(string programs, string version)
    {
        return Path.Combine(programs, Product + " " + version + ".lnk");
    }

    private static void RegisterInstall(string root, string version, string programs, string keyName)
    {
        string target = Path.Combine(root, version);
        string executable = Path.Combine(target, "WriterRust.exe");
        string shortcutPath = ShortcutPath(programs, version);
        string uninstaller = Path.Combine(target, "Uninstall.ps1");
        WriteUninstaller(uninstaller, root, version, shortcutPath, keyName);
        EnsureDirectory(programs);
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
        dynamic shortcut = shell.CreateShortcut(shortcutPath);
        shortcut.TargetPath = executable;
        shortcut.WorkingDirectory = target;
        shortcut.Description = Product + " " + version;
        shortcut.Save();

        using (var entry = Registry.CurrentUser.CreateSubKey(keyName))
        {
            entry.SetValue("DisplayName", Product + " " + version);
            entry.SetValue("DisplayVersion", version);
            entry.SetValue("DisplayIcon", "\"" + executable + "\",0");
            entry.SetValue("InstallLocation", target);
            entry.SetValue("UninstallString", "\"" + PowerShellPath() + "\" " +
                UninstallArguments(uninstaller));
            entry.SetValue("NoModify", 1);
            entry.SetValue("NoRepair", 1);
        }
    }

    private static string Literal(string value)
    {
        return "([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('" +
               Convert.ToBase64String(Encoding.Unicode.GetBytes(value)) + "')))";
    }

    private static void WriteUninstaller(string path, string root, string version, string shortcut, string keyName)
    {
        string script;
        using (var reader = new StreamReader(Resource("uninstall")))
            script = reader.ReadToEnd();
        string args = " -Root " + Literal(root) + " -Version " + Literal(version) +
                      " -Shortcut " + Literal(shortcut) + " -RegistryKey " + Literal(@"HKCU:\" + keyName) +
                      " -Uninstaller " + Literal(path) +
                      " -Files @(" + String.Join(",", Array.ConvertAll(Files, Literal)) + ")";
        string command = "param([switch]$Verify)\n& {\n" + script + "\n}" + args + " -Verify:$Verify\n";
        if (File.Exists(path))
        {
            if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0 || File.ReadAllText(path) != command)
                throw new IOException("The uninstall script already exists with different contents.");
            return;
        }
        using (var output = new FileStream(path, FileMode.CreateNew, FileAccess.Write))
        using (var writer = new StreamWriter(output, new UTF8Encoding(true)))
            writer.Write(command);
    }

    private static string UninstallArguments(string path)
    {
        return "-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File \"" + path + "\"";
    }

    private static string PowerShellPath()
    {
        return Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
    }

    private static Stream Resource(string name)
    {
        var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("writer." + name);
        if (stream == null)
            throw new InvalidDataException("Package file missing: " + name);
        return stream;
    }

    private static void EnsureDirectory(string path)
    {
        Directory.CreateDirectory(path);
        CheckDirectory(path);
    }

    private static void CheckDirectory(string path)
    {
        var attributes = File.GetAttributes(path);
        if ((attributes & FileAttributes.Directory) == 0 || (attributes & FileAttributes.ReparsePoint) != 0)
            throw new IOException("Setup requires a regular install directory.");
    }

    private static void ConfirmInstalled(string target)
    {
        CheckDirectory(target);
        if (File.Exists(Path.Combine(target, "portable.flag")))
            throw new IOException("This version folder is in portable mode.");
        using (var digest = SHA256.Create())
        {
            foreach (string file in Files)
            {
                string path = Path.Combine(target, file);
                if (!File.Exists(path) || (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("This version folder already exists with different contents.");
                using (var installed = File.OpenRead(path))
                using (var expected = Resource(file))
                {
                    if (Convert.ToBase64String(digest.ComputeHash(installed)) !=
                        Convert.ToBase64String(digest.ComputeHash(expected)))
                        throw new IOException("This version folder already exists with different contents.");
                }
            }
        }
    }

    private static void Install(string root, string version)
    {
        string target = Path.Combine(root, version);
        if (Directory.Exists(target))
        {
            ConfirmInstalled(target);
            return;
        }

        string staging = Path.Combine(root, ".setup-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(staging);
        try
        {
            foreach (string file in Files)
            {
                using (var source = Resource(file))
                using (var output = new FileStream(Path.Combine(staging, file), FileMode.CreateNew, FileAccess.Write))
                    source.CopyTo(output);
            }

            try { Directory.Move(staging, target); }
            catch (IOException)
            {
                if (!Directory.Exists(target))
                    throw;
                // Another setup may have published the same version.
                ConfirmInstalled(target);
            }
        }
        finally
        {
            if (Directory.Exists(staging))
                RemoveFixtureFiles(staging);
        }
    }

    private static void RemoveFixtureFiles(string directory)
    {
        foreach (string file in Files)
            File.Delete(Path.Combine(directory, file));
        Directory.Delete(directory);
    }

    private static void Verify(string version)
    {
        string root = Path.Combine(Path.GetTempPath(), "writer-setup-verify-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        string target = Path.Combine(root, version);
        string fixture = Path.Combine(target, "draft-fixture.txt");
        try
        {
            Install(root, version);
            File.WriteAllText(fixture, "user data fixture");
            Install(root, version);
            File.WriteAllText(Path.Combine(target, "README.md"), "changed documentation");
            bool refused = false;
            try { Install(root, version); }
            catch (IOException) { refused = true; }
            if (!refused || File.ReadAllText(fixture) != "user data fixture" ||
                File.ReadAllText(Path.Combine(target, "README.md")) != "changed documentation" ||
                File.Exists(Path.Combine(target, "portable.flag")) ||
                Directory.GetFileSystemEntries(target).Length != Files.Length + 1)
                throw new IOException("The installer fixture failed.");
        }
        finally
        {
            if (Directory.Exists(target))
            {
                File.Delete(fixture);
                RemoveFixtureFiles(target);
            }
            Directory.Delete(root);
        }
        VerifyUninstall(version);
    }

    private static int RunUninstallFixture(string uninstaller)
    {
        var start = new ProcessStartInfo(PowerShellPath(), UninstallArguments(uninstaller) + " -Verify");
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        using (var process = Process.Start(start))
        {
            if (!process.WaitForExit(30000))
            {
                process.Kill();
                throw new IOException("Uninstall fixture timed out.");
            }
            return process.ExitCode;
        }
    }

    private static void VerifyUninstall(string version)
    {
        string id = Guid.NewGuid().ToString("N");
        string key = @"Software\WriterRustSetupVerify-" + id;
        string root = Path.Combine(Path.GetTempPath(), "writer's setup & verify-" + id);
        string programs = Path.Combine(root, "shortcuts");
        string shortcut = ShortcutPath(programs, version);
        string target = Path.Combine(root, version);
        string fixture = Path.Combine(target, "draft-fixture.txt");
        string portable = Path.Combine(target, "portable.flag");
        string executable = Path.Combine(target, "WriterRust.exe");
        string uninstaller = Path.Combine(target, "Uninstall.ps1");
        Directory.CreateDirectory(root);
        try
        {
            Install(root, version);
            RegisterInstall(root, version, programs, key);
            RegisterInstall(root, version, programs, key);
            dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
            dynamic link = shell.CreateShortcut(shortcut);
            using (var entry = Registry.CurrentUser.OpenSubKey(key))
            {
                if (!File.Exists(shortcut) || link.TargetPath != executable || link.WorkingDirectory != target ||
                    entry == null || (string)entry.GetValue("DisplayVersion") != version ||
                    String.IsNullOrEmpty((string)entry.GetValue("UninstallString")))
                    throw new IOException("The installation registration fixture failed.");
            }
            File.WriteAllText(fixture, "user data fixture");
            File.WriteAllText(portable, "");
            if (RunUninstallFixture(uninstaller) == 0 || !File.Exists(executable))
                throw new IOException("Uninstall accepted a portable folder.");
            File.Delete(portable);
            using (File.OpenRead(executable))
                if (RunUninstallFixture(uninstaller) == 0 || !File.Exists(shortcut) ||
                    Files.Length + 2 != Directory.GetFileSystemEntries(target).Length)
                    throw new IOException("Uninstall removed files while the executable was locked.");
            if (RunUninstallFixture(uninstaller) != 0 ||
                Directory.GetFileSystemEntries(target).Length != 1 || File.ReadAllText(fixture) != "user data fixture" ||
                File.Exists(shortcut))
                throw new IOException("The uninstall fixture failed.");
            using (var entry = Registry.CurrentUser.OpenSubKey(key))
                if (entry != null)
                    throw new IOException("Uninstall did not unregister the installed version.");
        }
        finally
        {
            Registry.CurrentUser.DeleteSubKey(key, false);
            if (Directory.Exists(programs))
            {
                File.Delete(shortcut);
                Directory.Delete(programs);
            }
            if (Directory.Exists(target))
            {
                File.Delete(portable);
                File.Delete(fixture);
                File.Delete(uninstaller);
                RemoveFixtureFiles(target);
            }
            Directory.Delete(root);
        }
    }
}
