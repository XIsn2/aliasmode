using System.Windows;
using System.Windows.Input;

namespace AliasModeSync;

public partial class CustomLayoutDialog : Window
{
    public int Rows { get; private set; }
    public int Cols { get; private set; } = 3;
    public int StartX { get; private set; }
    public int StartY { get; private set; }
    public int GapPx { get; private set; }

    public CustomLayoutDialog()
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

    private void BtnApply_Click(object sender, RoutedEventArgs e)
    {
        int.TryParse(TxtRows.Text, out int r);
        int.TryParse(TxtCols.Text, out int c);
        int.TryParse(TxtStartX.Text, out int sx);
        int.TryParse(TxtStartY.Text, out int sy);
        int.TryParse(TxtGap.Text, out int gap);

        Rows = Math.Max(0, r);
        Cols = Math.Max(0, c);
        StartX = Math.Max(0, sx);
        StartY = Math.Max(0, sy);
        GapPx = Math.Clamp(gap, 0, 60);
        DialogResult = true;
        Close();
    }
}
