using System;
using System.Runtime.InteropServices;
using System.Text;

internal static class Probe
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Buffer { public IntPtr Data; public UIntPtr Length; }

    [DllImport("olw_probe.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int olw_echo(byte[] input, UIntPtr length, out Buffer output);

    [DllImport("olw_probe.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern void olw_release(ref Buffer output);

    public static void Main()
    {
        if (IntPtr.Size != 4) throw new InvalidOperationException("Run as x86");
        byte[] bytes = Encoding.UTF8.GetBytes("\u5716\u7247\0<!--more-->");
        for (int i = 0; i < 1000; ++i)
        {
            Buffer result;
            int status = olw_echo(bytes, (UIntPtr)bytes.Length, out result);
            try
            {
                if (status != 0 || result.Length.ToUInt32() != bytes.Length)
                    throw new InvalidOperationException("Bad result");
                for (int j = 0; j < bytes.Length; ++j)
                    if (Marshal.ReadByte(result.Data, j) != bytes[j])
                        throw new InvalidOperationException("Byte mismatch");
            }
            finally { olw_release(ref result); }
            if (result.Data != IntPtr.Zero || result.Length != UIntPtr.Zero)
                throw new InvalidOperationException("Handle not cleared");
        }
        Console.WriteLine("x86 .NET / Rust: 1000 round trips passed");
    }
}
