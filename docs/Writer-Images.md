# Working with pictures in Writer

This guide covers pasting and adjusting pictures in the WebView2 editor, and publishing them over FTP or to your blog's media library.

## 1. Turn on the WebView2 editor

1. Open **File → Options** and choose **Editing** on the left.
2. Select **Use WebView2 editor (experimental)** and click OK.
3. Open a new editor window. The setting applies to new windows only; windows that are already open do not change.

When the status bar at the bottom of the window starts with `WebView2 |`, you are in the WebView2 editor.

If WebView2 is not available on the computer, Writer shows "WebView2 is unavailable. This window will use the classic editor." and falls back to the classic editor.

## 2. Paste a clipboard picture with Ctrl+V

1. Copy a picture: a screenshot, a picture from an image program, or picture files copied in File Explorer.
2. Click in the **body** of the post in the main window, where you want the picture to go.
3. Press **Ctrl+V**. You can also click **Paste picture from clipboard** on the editor toolbar.

Things to know:

- If the cursor is in the **title** field, Ctrl+V pastes text into the title and does not insert a picture.
- Screenshots are saved as PNG with a generated name (`image_….png`). For a meaningful file name, save the picture to a file first and then copy and paste the file, or use **Insert picture from this computer…** on the toolbar.
- Several copied picture files are inserted in order. If one fails, the rest are skipped.
- If the clipboard holds text, it is pasted as plain text, without formatting.
- You cannot drag files into the editor from outside.
- If you see "Unable to insert the image. Check its format or copy it again.", copy the picture again or use a picture file instead.

A pasted picture lives only in the local draft. Nothing is uploaded until you post.

## 3. Change the size and the alt text

Click the picture. The **Picture Tools → Format** tab appears on the ribbon.

**Size**

- Type pixel values in **Width** and **Height**.
- With **Lock aspect ratio** on, changing one side changes the other.
- **Custom size** offers Small, Medium, Large and Original. **Set default sizes...** changes those presets.

**Alt text**

1. Click **Alt text**.
2. Fill in **Alternate text** (the description used when the picture cannot be shown, and by screen readers) and, if you want one, **Title**.
3. Click OK.

The same tab also sets alignment, margins and the picture link.

Not available in the WebView2 editor: crop, rotate, tilt, and picture styles and effects. Those buttons are disabled.

## 4. Add a watermark (switches to the classic editor)

Watermark has no WebView2 version, so Writer hands the window over to the classic editor.

1. Press **Ctrl+S** first to save the draft.
2. Select the picture and click **Watermark** on the **Format** tab.
3. The window switches to the classic editor, selects the same picture and opens the **Watermark** dialog.
4. Set **Watermark text**, **Font family**, **Size** and **Position**, then click OK.

Limits:

- Only pictures inserted from this computer or the clipboard can be watermarked. Pictures from the web, animated GIFs and WMF/EMF pictures cannot; the button is disabled for them.
- After the switch, this window stays in the classic editor. To return to WebView2, save and open a new window.
- The post and any unsaved changes move across with it. Nothing needs retyping.
- If the dialog has not appeared after about 15 seconds, select the picture in the classic editor and click **Watermark** again.

## 5. Set up FTP upload

1. On the **Blog Account** tab of the ribbon, click **Blog options**, then choose **Pictures** on the left.
2. Under **Upload**, select **FTP site**. The default WinInet FTP sends credentials in clear text. For secure transfers, open **Transfer protocol…** first, select explicit FTPS or SFTP, click OK, then click **Change FTP settings...**.
3. Fill in the **FTP Settings** dialog:

| Field | What to enter |
|---|---|
| **Host name** | The FTP server, for example `ftp.example.com` |
| **User name**, **Password** | The FTP account. If **Remember my password** is cleared, Writer asks again when it uploads |
| **Path of the publishing folder** | The folder on the FTP server where pictures go, for example `/public_html/images`. Use **…** to browse with WinInet only |
| **Web address of the publishing folder** | The public address of that same folder, for example `https://example.com/images` |

4. Click OK. WinInet connects to check the settings. For Rust transfers, return to **Transfer protocol…** and click **Test connection**. For SFTP, verify the SHA-256 fingerprint with the host before trusting it. SFTP supports password and keyboard-interactive authentication.
5. If secure transfer fails, check the host, port and certificate or host key. Rust transfers stop if `olw_upload.dll` is missing. Use a dedicated folder. Writer compares the previous path and size when replacing an upload, so a different file of the same size could be overwritten.

**The path and the web address must point to the same folder.** The picture address in your post is built like this:

```
web address of the publishing folder + / + subfolder and file name
https://example.com/images/my-post/photo.png
```

If the path is right but the web address is wrong, the upload succeeds and the picture still does not show in the post.

If you select **FTP site** without a host name, Writer will not let you save the settings.

## 6. Save a draft

- **Save** (Ctrl+S): saved on this computer only. Pictures stay local. Nothing is sent or uploaded.
- **Post draft to blog** (Ctrl+Shift+D): sends the post to your blog as a draft. Pictures are uploaded at this point.
- **Publish** (Ctrl+Shift+P): publishes the post. Pictures are uploaded at this point too.

Before it posts a draft or publishes, Writer saves the local draft for you.

## 7. When you post: FTP compared with the media library

| | FTP site | Blog service / WordPress media library |
|---|---|---|
| Where pictures go | The FTP folder you set | Your blog's own media library |
| Picture address | The **web address of the publishing folder** plus the file name | Assigned by the blog |
| Listed in the WordPress media library | No | Yes |
| Thumbnails and media management | Not handled by the blog | Handled by the blog |
| Account needed | The FTP account | The blog account |

Also:

- For a WordPress REST account the option reads **WordPress media library**. For other accounts it reads **Blog service**. They mean the same thing.
- With FTP, pictures go over FTP **only**. They are never sent to the media library.
- If a file with the same name already exists on the FTP server, the new picture is renamed (`photo_1.png`, `photo_2.png`).
- When you post the same post again, a picture that was already uploaded overwrites its own file. No second copy is made.
- If the FTP connection fails, posting stops with an error and the post is not sent.

## 8. Testing safely

The first time you set this up, run one test that cannot affect your live site:

1. **Use a test folder.** Create a folder such as `/images/test` on the FTP server and point both the path and the web address at it.
2. **Use a dedicated FTP account.** Limit it to the picture folder. Do not use the main hosting account.
3. **Save a local draft first.** Press Ctrl+S before you paste, resize or watermark.
4. **Use Post draft to blog, not Publish.** The pictures are uploaded, and the post stays private.
5. **Check the picture address.** Open the draft in your blog's admin and confirm the pictures show. Then paste a picture address into a private browser window to confirm it loads without signing in.
6. **Post it again.** Edit the post and send it once more, and confirm the pictures were not uploaded twice.
7. **Clean up.** Delete the test draft and the test files on the FTP server, then set the path and web address back to the real folder.

Try the WebView2 editor on a post that does not matter first. It is still experimental.
