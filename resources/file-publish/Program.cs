using System;
using System.IO;
using System.Text;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
using FILETIME = System.Runtime.InteropServices.ComTypes.FILETIME;
internal static class Program {
  [StructLayout(LayoutKind.Sequential)]
  struct FileInfoByHandle {
    public uint attributes;
    public FILETIME created, accessed, written;
    public uint volume, sizeHigh, sizeLow, links, indexHigh, indexLow;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern SafeFileHandle CreateFileW(string name, uint access, FileShare share, IntPtr security, FileMode mode, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInfoByHandle info);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool SetFileInformationByHandle(SafeFileHandle file, int kind, byte[] info, int length);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern uint GetFinalPathNameByHandleW(SafeFileHandle file, StringBuilder path, uint capacity, uint flags);

  static string ResolvedName(SafeFileHandle file) {
    var name = new StringBuilder(32768);
    uint length = GetFinalPathNameByHandleW(file, name, (uint)name.Capacity, 0);
    if (length == 0 || length >= name.Capacity) throw new IOException();
    return name.ToString();
  }

  // The same handle identifies and renames the selected entry. Never delete a
  // path after publication: another editor may already have saved there.
  static int RenameOriginal(string source, string target, string expected) {
    const uint DELETE = 0x10000, READ_ATTRIBUTES = 0x80, OPEN_REPARSE_POINT = 0x200000;
    using (var file = CreateFileW(source, DELETE | READ_ATTRIBUTES, FileShare.ReadWrite,
        IntPtr.Zero, FileMode.Open, OPEN_REPARSE_POINT, IntPtr.Zero)) {
      FileInfoByHandle info;
      if (file.IsInvalid || !GetFileInformationByHandle(file, out info))
        return Report("rejected", Marshal.GetLastWin32Error());
      // Match WorkspaceFiles.fileIdentity (bigint stat, Unix nanoseconds).
      ulong index = ((ulong)info.indexHigh << 32) | info.indexLow;
      long created = ((long)info.created.dwHighDateTime << 32) | (uint)info.created.dwLowDateTime;
      string identity = info.volume + ":" + index;
      if (created > 116444736000000000L) identity += ":" + (created - 116444736000000000L) * 100;
      if (index == 0 || identity != expected || (info.attributes & (uint)(FileAttributes.ReparsePoint | FileAttributes.Directory)) != 0)
        return Report("changed", 0);

      // Windows can coalesce two links to the same file even with replacement
      // disabled. Allow a spelling change of this entry, never a second entry.
      if (info.links > 1) {
        using (var other = CreateFileW(target, READ_ATTRIBUTES, FileShare.ReadWrite | FileShare.Delete,
            IntPtr.Zero, FileMode.Open, OPEN_REPARSE_POINT, IntPtr.Zero)) {
          if (other.IsInvalid) {
            int code = Marshal.GetLastWin32Error();
            if (code != 2 && code != 3) return Report("rejected", code);
          } else if (ResolvedName(other) != ResolvedName(file)) return Report("rejected", 183);
        }
      }

      // FILE_RENAME_INFO: ReplaceIfExists = FALSE, aligned NULL RootDirectory,
      // DWORD byte count, then the absolute UTF-16 destination.
      int lengthOffset = 2 * IntPtr.Size;
      byte[] name = Encoding.Unicode.GetBytes(target);
      byte[] rename = new byte[lengthOffset + 4 + name.Length + 2];
      BitConverter.GetBytes(name.Length).CopyTo(rename, lengthOffset);
      name.CopyTo(rename, lengthOffset + 4);
      const int FileRenameInfo = 3;
      if (!SetFileInformationByHandle(file, FileRenameInfo, rename, rename.Length))
        return Report("rejected", Marshal.GetLastWin32Error());
      return Report("published", 0);
    }
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool MoveFileExW(string source, string target, uint flags);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool GetVolumePathNameW(string path, StringBuilder volume, uint length);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool GetVolumeInformationW(string root, StringBuilder name, uint nameLength, out uint serial, out uint maxName, out uint flags, StringBuilder fsName, uint fsLength);
  static int Report(string status, int code) { Console.Write("{\"status\":\"" + status + "\",\"code\":" + code + "}"); return 0; }
  static int Main(string[] args) {
    Console.OutputEncoding = new UTF8Encoding(false);
    if (args.Length != 3 && args.Length != 4) return Report("rejected", 87);
    try {
      if (args.Length == 4) return args[2] == "rename-original"
        ? RenameOriginal(args[0], args[1], args[3]) : Report("rejected", 87);
      string source=Path.GetFullPath(args[0]), target=Path.GetFullPath(args[1]);
      if (!String.Equals(Path.GetDirectoryName(source),Path.GetDirectoryName(target),StringComparison.OrdinalIgnoreCase)
        || String.Equals(source,target,StringComparison.OrdinalIgnoreCase)) return Report("rejected",87);
      if ((File.GetAttributes(source) & (FileAttributes.ReparsePoint|FileAttributes.Directory)) != 0) return Report("rejected",87);
      if (args[2] == "no-hardlinks-only") {
        var volume=new StringBuilder(32768); uint serial, maxName, flags;
        if (!GetVolumePathNameW(source,volume,(uint)volume.Capacity)) return Report("rejected",Marshal.GetLastWin32Error());
        if (!GetVolumeInformationW(volume.ToString(),null,0,out serial,out maxName,out flags,null,0)) return Report("rejected",Marshal.GetLastWin32Error());
        if ((flags & 0x00400000) != 0) return Report("hardlinks-supported",0);
      } else if (args[2] != "same-directory") return Report("rejected",87);
      // No REPLACE_EXISTING or COPY_ALLOWED: existing targets and cross-volume moves fail.
      if (MoveFileExW(source,target,8)) return Report("published",0);
      return Report("rejected",Marshal.GetLastWin32Error());
    } catch (IOException) { return Report("rejected",5); }
      catch (UnauthorizedAccessException) { return Report("rejected",5); }
      catch (ArgumentException) { return Report("rejected",87); }
      catch { return Report("unknown",0); }
  }
}
