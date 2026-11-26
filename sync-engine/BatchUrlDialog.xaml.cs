using System.Windows;
using System.Windows.Input;

namespace AliasModeSync;

public partial class BatchUrlDialog : Window
{
    public List<string> Urls { get; private set; } = new();
    public bool PerEnvironmentMode { get; private set; }
    public bool OpenInNewTab { get; private set; } = true;

    public BatchUrlDialog()
    {
        InitializeComponent();
    }

    private void Header_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.LeftButton == MouseButtonState.Pressed) DragMove();
    }

    private void BtnCancel_Click(object sender, RoutedEventArgs e)
    {
        DialogResult = false;
        Close();
    }

    private void BtnOpen_Click(object sender, RoutedEventArgs e)
    {
        Urls = TxtUrls.Text
            .Split(new[] { "\r\n", "\n" }, StringSplitOptions.RemoveEmptyEntries)
            .Select(u => u.Trim())
            .Where(u => u.Length > 0)
            .ToList();

        if (Urls.Count == 0) return;

        PerEnvironmentMode = RbPerEnvUrl.IsChecked == true;
        OpenInNewTab = ChkOpenInNewTab.IsChecked == true;
        DialogResult = true;
        Close();
    }
}
