using System.Windows;
using System.Windows.Controls;
using Glance.Services;

namespace Glance.Pages;

public partial class HashPage : UserControl
{
    static readonly TimeSpan ClearAfter = TimeSpan.FromSeconds(30);

    public HashPage()
    {
        InitializeComponent();
        Input.TextChanged += (_, _) =>
        {
            Results.ItemsSource = null;
            Status.Text = "UTF-8";
        };
    }

    void Compute(object sender, RoutedEventArgs e)
    {
        Results.ItemsSource = TextHashes.Compute(Input.Text);
        ResultsScroll.ScrollToTop();
        Status.Text = "UTF-8";
    }

    void Copy(object sender, RoutedEventArgs e)
    {
        var digest = (TextHashes.Digest)((Button)sender).DataContext;
        Status.Text = ClipboardHistory.CopySecret(digest.Value, ClearAfter)
            ? $"Copied {digest.Algorithm}. Clipboard clears in {ClearAfter.TotalSeconds:0}s."
            : "Clipboard busy, try again.";
    }
}
