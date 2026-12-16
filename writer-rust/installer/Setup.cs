using System;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Windows.Forms;

internal static class Setup
{
    private static readonly string[] Files = { "WriterRust.exe", "README.md", "CHANGELOG.md", "CHANGELOG.en.md", "ROADMAP.md", "license.txt", "NOTICES.txt" };
    private const string Product = "Writer Rust";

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

            EnsureDirectory(local);
            EnsureDirectory(parent);
            EnsureDirectory(install);
            Install(install, version);
            string done = chinese ? "Writer Rust 已就緒。請從以下位置開啟 WriterRust.exe。\n\n"
                                   : "Writer Rust is ready. Open WriterRust.exe from this folder.\n\n";
            MessageBox.Show(done + target, Product, MessageBoxButtons.OK, MessageBoxIcon.Information);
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
    }
}
