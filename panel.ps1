[CmdletBinding()]
param([switch]$SelfTest, [ValidateNotNullOrEmpty()][string]$DemoPath)
$ErrorActionPreference = 'Stop'
$runChecks = [bool]$SelfTest
if ($DemoPath) {
 $SelfTest = $true
 $DemoPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($DemoPath)
 if ([IO.Path]::GetExtension($DemoPath) -ne '.png') { throw 'DemoPath must be a PNG file.' }
}
Add-Type -AssemblyName PresentationFramework,PresentationCore,WindowsBase
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw '请使用 Windows PowerShell 的 -STA 参数运行。' }

function Invoke-BridgePanel($registry, [switch]$RenderDemo) {
# Render labels as WPF content. Only validated IDs are passed to the command line.
if ($registry.version -ne 1 -or $registry.agents -isnot [array] -or $registry.agents.Count -lt 2) {
 throw 'Invalid agents.json registry.'
}
$agentNames = @{}
$agentAuto = @{}
$agentOrder = @(foreach ($agent in $registry.agents) {
 if ($agent.PSObject.Properties['enabled']) {
  if ($agent.enabled -isnot [bool]) { throw 'Invalid enabled flag in agents.json.' }
  if (-not $agent.enabled) { continue }
 }
 $id = $agent.id
 if ($id -isnot [string] -or $id -cnotmatch '\A[a-z][a-z0-9-]{1,31}\z' -or $id -in 'codexall','constructor','prototype' -or $agentNames.ContainsKey($id)) {
  throw 'Invalid or duplicate agent ID in agents.json.'
 }
 if ($agent.label -isnot [string] -or -not $agent.label.Trim() -or $agent.label -match '[\x00-\x1f\x7f]' -or $agent.auto -isnot [bool] -or ($id -eq 'codex' -and $agent.auto)) {
  throw ('Invalid label or auto flag for '+$id)
 }
 $agentNames[$id] = $agent.label.Trim()
 $agentAuto[$id] = $agent.auto
 $id
})
if (-not $agentNames.ContainsKey('codex') -or $agentOrder.Count -lt 2) { throw 'Enable Codex and at least one other agent in agents.json.' }
$firstSource = if ($agentNames.ContainsKey('dsh')) { 'dsh' } else { @($agentOrder | Where-Object { $_ -ne 'codex' })[0] }
$fromCodex = if ($agentNames.ContainsKey('claude')) { 'claude' } else { $firstSource }
[xml]$visual = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="对话同步  ·  Codex" WindowStartupLocation="CenterScreen" Width="1088" Height="756" MinWidth="904" MinHeight="558"
        Background="#F4F6F8" Foreground="#182B3B" FontFamily="Microsoft YaHei UI, Segoe UI" FontSize="13" UseLayoutRounding="True" TextOptions.TextFormattingMode="Display">
 <Window.Resources>
  <SolidColorBrush x:Key="Line" Color="#E3E8EC"/>
  <SolidColorBrush x:Key="Muted" Color="#5D7281"/>
  <SolidColorBrush x:Key="Teal" Color="#086C63"/>
  <Style TargetType="Button">
   <Setter Property="Background" Value="White"/><Setter Property="Foreground" Value="#263F4D"/><Setter Property="Cursor" Value="Hand"/>
   <Setter Property="BorderBrush" Value="#CFD9DF"/><Setter Property="BorderThickness" Value="1"/><Setter Property="Padding" Value="14,7"/>
   <Setter Property="Template"><Setter.Value><ControlTemplate TargetType="Button">
    <Border x:Name="ButtonShape" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" Padding="{TemplateBinding Padding}" Background="{TemplateBinding Background}" CornerRadius="7"><ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/></Border>
    <ControlTemplate.Triggers><Trigger Property="IsMouseOver" Value="True"><Setter Property="BorderBrush" Value="#429E93"/><Setter TargetName="ButtonShape" Property="Opacity" Value="0.84"/></Trigger><Trigger Property="IsPressed" Value="True"><Setter TargetName="ButtonShape" Property="Opacity" Value="0.67"/></Trigger><Trigger Property="IsEnabled" Value="False"><Setter TargetName="ButtonShape" Property="Opacity" Value="0.48"/></Trigger></ControlTemplate.Triggers>
   </ControlTemplate></Setter.Value></Setter>
  </Style>
  <Style TargetType="ComboBox">
   <Setter Property="Cursor" Value="Hand"/>
   <Setter Property="Template"><Setter.Value><ControlTemplate TargetType="ComboBox">
    <Grid>
     <Border Name="Outline" BorderThickness="1" BorderBrush="{TemplateBinding BorderBrush}" Background="{TemplateBinding Background}" CornerRadius="7">
      <DockPanel Margin="11,0">
       <Path DockPanel.Dock="Right" Data="M0,0 L4,4 L8,0" Stroke="#537080" StrokeThickness="1.5" VerticalAlignment="Center" Margin="8,0,0,0"/>
       <ContentPresenter VerticalAlignment="Center" Content="{TemplateBinding SelectionBoxItem}" ContentTemplate="{TemplateBinding SelectionBoxItemTemplate}" ContentTemplateSelector="{TemplateBinding ItemTemplateSelector}"/>
      </DockPanel>
     </Border>
     <ToggleButton Focusable="False" ClickMode="Press" IsChecked="{Binding IsDropDownOpen, Mode=TwoWay, RelativeSource={RelativeSource TemplatedParent}}">
      <ToggleButton.Template><ControlTemplate TargetType="ToggleButton"><Border Background="Transparent"/></ControlTemplate></ToggleButton.Template>
     </ToggleButton>
     <Popup Name="PART_Popup" Placement="Bottom" IsOpen="{TemplateBinding IsDropDownOpen}" AllowsTransparency="True" Focusable="False">
      <Border Background="White" BorderBrush="#CFD9DF" BorderThickness="1" CornerRadius="6" Margin="0,2" Padding="3" MinWidth="{Binding ActualWidth, RelativeSource={RelativeSource TemplatedParent}}" MaxHeight="{TemplateBinding MaxDropDownHeight}">
       <ScrollViewer VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled" CanContentScroll="True"><ItemsPresenter KeyboardNavigation.DirectionalNavigation="Contained"/></ScrollViewer>
      </Border>
     </Popup>
    </Grid>
    <ControlTemplate.Triggers>
     <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="Outline" Property="BorderBrush" Value="#429E93"/></Trigger>
     <Trigger Property="IsKeyboardFocusWithin" Value="True"><Setter TargetName="Outline" Property="BorderBrush" Value="#086C63"/></Trigger>
     <Trigger Property="IsEnabled" Value="False"><Setter TargetName="Outline" Property="Opacity" Value="0.55"/></Trigger>
    </ControlTemplate.Triggers>
   </ControlTemplate></Setter.Value></Setter>
  </Style>
  <Style x:Key="Source" TargetType="RadioButton">
   <Setter Property="GroupName" Value="Origins"/><Setter Property="Foreground" Value="#3E5567"/><Setter Property="Cursor" Value="Hand"/><Setter Property="Margin" Value="0,0,0,7"/>
   <Setter Property="Template"><Setter.Value><ControlTemplate TargetType="RadioButton">
    <Border Name="Pad" CornerRadius="8" Padding="12,11" Background="Transparent"><DockPanel><Ellipse Name="Dot" Fill="#CDD6DE" Width="7" Height="7" DockPanel.Dock="Right"/><ContentPresenter VerticalAlignment="Center"/></DockPanel></Border>
    <ControlTemplate.Triggers>
     <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="Pad" Property="Background" Value="#F0F4F6"/></Trigger>
     <Trigger Property="IsChecked" Value="True"><Setter TargetName="Pad" Property="Background" Value="#E1F3EE"/><Setter TargetName="Dot" Property="Fill" Value="#0B8376"/><Setter Property="Foreground" Value="#075F56"/><Setter Property="FontWeight" Value="SemiBold"/></Trigger>
    </ControlTemplate.Triggers>
   </ControlTemplate></Setter.Value></Setter>
  </Style>
  <Style x:Key="Mode" TargetType="RadioButton">
   <Setter Property="GroupName" Value="Modes"/><Setter Property="Cursor" Value="Hand"/><Setter Property="Foreground" Value="#425D6D"/>
   <Setter Property="Template"><Setter.Value><ControlTemplate TargetType="RadioButton">
    <Border Name="Pad" CornerRadius="6" Background="Transparent" Padding="15,8"><ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/></Border>
    <ControlTemplate.Triggers>
     <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="Pad" Property="Background" Value="#DDE5EB"/></Trigger>
     <Trigger Property="IsChecked" Value="True"><Setter TargetName="Pad" Property="Background" Value="#086C63"/><Setter Property="Foreground" Value="White"/><Setter Property="FontWeight" Value="SemiBold"/></Trigger>
    </ControlTemplate.Triggers>
   </ControlTemplate></Setter.Value></Setter>
  </Style>
  <Style TargetType="ListBoxItem"><Setter Property="Focusable" Value="False"/><Setter Property="Template"><Setter.Value><ControlTemplate TargetType="ListBoxItem"><ContentPresenter/></ControlTemplate></Setter.Value></Setter></Style>
  <Style x:Key="Pick" TargetType="CheckBox">
   <Setter Property="Cursor" Value="Hand"/>
   <Setter Property="Template"><Setter.Value><ControlTemplate TargetType="CheckBox">
    <Border x:Name="Bg" Background="White" BorderBrush="#EEF1F4" BorderThickness="0,0,0,1" Padding="16,10,6,10">
     <Grid>
      <Grid.ColumnDefinitions><ColumnDefinition Width="31"/><ColumnDefinition Width="*"/><ColumnDefinition Width="150"/><ColumnDefinition Width="86"/></Grid.ColumnDefinitions>
      <Border x:Name="Box" CornerRadius="4" Height="17" Width="17" BorderThickness="1" BorderBrush="#AABCC6" HorizontalAlignment="Left" Background="#FFF">
       <Path x:Name="Tick" Visibility="Hidden" Data="M2,6 L5.2,9.2 L11,3" Stroke="White" StrokeThickness="1.9" VerticalAlignment="Center" HorizontalAlignment="Center" StrokeLineJoin="Round"/>
      </Border>
      <TextBlock Grid.Column="1" Foreground="#233D4D" Text="{Binding Caption}" ToolTip="{Binding Caption}" Margin="0,0,16,0" TextTrimming="CharacterEllipsis" VerticalAlignment="Center"/>
      <TextBlock Grid.Column="2" Foreground="#5D7281" Text="{Binding Stamp}" VerticalAlignment="Center" FontFamily="Segoe UI" FontSize="13"/>
      <Border Grid.Column="3" CornerRadius="5" Padding="9,3" Background="{Binding Tone}" HorizontalAlignment="Left" VerticalAlignment="Center"><TextBlock Text="{Binding Badge}" Foreground="{Binding Ink}" FontSize="12"/></Border>
     </Grid>
    </Border>
    <ControlTemplate.Triggers>
     <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="Bg" Property="Background" Value="#F4F8FA"/></Trigger>
     <Trigger Property="IsChecked" Value="True"><Setter TargetName="Bg" Property="Background" Value="#EDF9F6"/><Setter TargetName="Box" Property="Background" Value="#086C63"/><Setter TargetName="Box" Property="BorderBrush" Value="#086C63"/><Setter TargetName="Tick" Property="Visibility" Value="Visible"/></Trigger>
     <Trigger Property="IsEnabled" Value="False"><Setter TargetName="Box" Property="Background" Value="#EDF0F2"/><Setter TargetName="Box" Property="BorderBrush" Value="#DBE2E7"/><Setter Property="Cursor" Value="Arrow"/></Trigger>
    </ControlTemplate.Triggers>
   </ControlTemplate></Setter.Value></Setter>
  </Style>
 </Window.Resources>
 <Grid Background="#F4F6F8">
  <Grid.RowDefinitions><RowDefinition Height="Auto"/><RowDefinition Height="*"/><RowDefinition Height="Auto"/></Grid.RowDefinitions>
  <Border Background="White" BorderBrush="{StaticResource Line}" BorderThickness="0,0,0,1" Padding="24,16">
   <DockPanel>
    <StackPanel DockPanel.Dock="Right" Orientation="Horizontal" VerticalAlignment="Center">
     <Ellipse Name="HealthDot" Width="8" Height="8" Fill="#8496A5"/><TextBlock Name="Health" Text="正在连接" Margin="8,0,20,0" VerticalAlignment="Center" Foreground="{StaticResource Muted}"/>
     <Button Name="Results" Content="续聊方式" IsEnabled="False" Margin="0,0,9,0" ToolTipService.ShowOnDisabled="True" ToolTip="向其他应用复制后，在本窗口查看路径与续聊方式"/>
     <Button Name="Verify" Content="核对 Codex" ToolTip="回读并核对已导入 Codex 的所有会话和项目归属"/><Button Name="Refresh" Content="刷新" Margin="9,0,0,0" ToolTip="重新读取当前来源，保留有效勾选"/>
    </StackPanel>
    <StackPanel Orientation="Horizontal">
     <Border Background="{StaticResource Teal}" Width="36" Height="36" CornerRadius="9" Margin="0,0,13,0"><Path Data="M2,4 H19 M13,0 L19,4 L13,9 M19,15 H2 M8,10 L2,15 L8,19" Stroke="White" StrokeThickness="1.8" StrokeLineJoin="Round" VerticalAlignment="Center" HorizontalAlignment="Center"/></Border>
     <TextBlock Text="对话同步" FontSize="21" FontWeight="SemiBold" VerticalAlignment="Center"/>
     <Border Width="1" Height="19" Background="{StaticResource Line}" Margin="18,0"/>
     <TextBlock Name="Workspace" VerticalAlignment="Center" Foreground="{StaticResource Muted}" Text="—" MaxWidth="140" TextTrimming="CharacterEllipsis"/>
    </StackPanel>
   </DockPanel>
  </Border>
  <Grid Grid.Row="1" Margin="18,17,18,8">
   <Grid.ColumnDefinitions><ColumnDefinition Width="186"/><ColumnDefinition Width="15"/><ColumnDefinition Width="*"/></Grid.ColumnDefinitions>
   <Border Background="White" BorderBrush="{StaticResource Line}" BorderThickness="1" CornerRadius="12" Padding="12,17,12,13">
    <DockPanel>
     <StackPanel DockPanel.Dock="Bottom" Margin="8,0,8,0">
      <Border Height="1" Background="{StaticResource Line}" Margin="0,0,0,12"/>
      <TextBlock Name="ScanLabel" Text="最近扫描" Foreground="{StaticResource Muted}" FontSize="12"/>
      <TextBlock Name="LastScan" Margin="0,3,0,0" Foreground="#344E5D" FontFamily="Segoe UI" Text="—"/>
     </StackPanel>
     <ScrollViewer Name="SourceScroll" VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled" Margin="0,0,0,10">
     <StackPanel>
      <TextBlock Text="对话来源" Foreground="{StaticResource Muted}" FontSize="12" Margin="10,0,0,12"/>
      <StackPanel Name="Sources"/>
      <TextBlock Text="在右侧选择目标。切换来源或目标会清空勾选。" Foreground="{StaticResource Muted}" Margin="10,10,10,0" TextWrapping="Wrap" FontSize="12" LineHeight="20"/>
     </StackPanel>
     </ScrollViewer>
    </DockPanel>
   </Border>
   <Grid Grid.Column="2">
    <Grid.RowDefinitions><RowDefinition Height="Auto"/><RowDefinition Height="13"/><RowDefinition Height="*"/></Grid.RowDefinitions>
    <Border Background="White" BorderBrush="{StaticResource Line}" BorderThickness="1" CornerRadius="12" Padding="19,15">
     <StackPanel>
      <DockPanel>
      <Border Name="ModePanel" DockPanel.Dock="Right" Background="#EFF3F6" CornerRadius="9" Padding="4" VerticalAlignment="Center" Margin="14,0,0,0">
       <UniformGrid Name="ModeSwitch" Rows="1" Columns="2" IsEnabled="False">
        <RadioButton Name="Auto" Content="自动抓取" Style="{StaticResource Mode}" ToolTip="定期抓取该来源中新增和更新的对话"/>
        <RadioButton Name="Manual" Content="手动选择" Style="{StaticResource Mode}" ToolTip="关闭当前来源的自动抓取，仅导入自己勾选的对话"/>
       </UniformGrid>
      </Border>
      <StackPanel Name="ManualOnly" Orientation="Horizontal" DockPanel.Dock="Right" Visibility="Collapsed" VerticalAlignment="Center">
       <CheckBox Name="AllProjects" Visibility="Collapsed" IsChecked="False" VerticalAlignment="Center" VerticalContentAlignment="Center" Content="包含其他项目" Margin="0,0,14,0" ToolTip="默认只列出当前工作区的对话。勾选后也会列出本机 Codex 其他项目的主对话。切换范围会取消勾选。"/>
       <Border Background="#E1F3EE" CornerRadius="7" Padding="13,8"><TextBlock Text="仅手动复制" Foreground="{StaticResource Teal}" FontWeight="SemiBold"/></Border>
      </StackPanel>
       <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
        <TextBlock Name="AgentName" MaxWidth="125" TextTrimming="CharacterEllipsis" ToolTip="{Binding RelativeSource={RelativeSource Self},Path=Text}" VerticalAlignment="Center" FontSize="17" FontWeight="SemiBold"/>
        <Path Data="M1,6 H19 M13,0 L19,6 L13,12" Stroke="#608091" StrokeThickness="1.6" StrokeLineJoin="Round" VerticalAlignment="Center" Margin="14,0"/>
        <TextBlock Text="目标" Foreground="{StaticResource Muted}" VerticalAlignment="Center" Margin="0,0,9,0"/>
        <ComboBox Name="Target" AutomationProperties.Name="目标应用" Width="158" Height="36" Padding="11,5" FontSize="14" FontWeight="SemiBold" VerticalContentAlignment="Center" DisplayMemberPath="Label" SelectedValuePath="Key" MaxDropDownHeight="264" ScrollViewer.VerticalScrollBarVisibility="Auto" BorderBrush="#9CB8B6" Background="White" Foreground="{StaticResource Teal}" ToolTip="{Binding RelativeSource={RelativeSource Self},Path=SelectedItem.Label}"/>
       </StackPanel>
      </DockPanel>
      <DockPanel Margin="0,9,0,0">
        <TextBlock Name="GroupInfo" MaxWidth="210" TextTrimming="CharacterEllipsis" ToolTip="{Binding RelativeSource={RelativeSource Self},Path=Text}" Margin="0,0,13,0" Foreground="{StaticResource Teal}" FontSize="12"/>
       <TextBlock Name="ModeHint" Text="读取本机对话列表…" Foreground="{StaticResource Muted}" FontSize="12" TextWrapping="Wrap"/>
      </DockPanel>
     </StackPanel>
    </Border>
    <Border Grid.Row="2" Background="White" BorderBrush="{StaticResource Line}" BorderThickness="1" CornerRadius="12">
     <Grid>
      <Grid.RowDefinitions><RowDefinition Height="Auto"/><RowDefinition Height="Auto"/><RowDefinition Height="*"/><RowDefinition Height="Auto"/></Grid.RowDefinitions>
      <Grid Name="Filters" Margin="16,14">
       <Grid.ColumnDefinitions><ColumnDefinition Width="*"/><ColumnDefinition Width="Auto"/><ColumnDefinition Width="Auto"/></Grid.ColumnDefinitions>
       <Border BorderBrush="#CFD9DF" BorderThickness="1" CornerRadius="7" Padding="11,0" Height="34">
        <DockPanel>
         <Path Data="M11,11 L16,16 M12,7 A5,5 0 1 1 2,7 A5,5 0 1 1 12,7" Stroke="#667F90" StrokeThickness="1.6" HorizontalAlignment="Center" VerticalAlignment="Center" Margin="0,0,10,0"/>
         <Grid><TextBlock Name="SearchHint" IsHitTestVisible="False" Text="搜索对话标题" Foreground="#768D9B" VerticalAlignment="Center"/><TextBox Name="Search" BorderThickness="0" Background="Transparent" VerticalContentAlignment="Center" Padding="0" MaxLength="256"/></Grid>
        </DockPanel>
       </Border>
       <ComboBox Name="Filter" Grid.Column="1" Width="120" SelectedIndex="0" Margin="10,0" VerticalContentAlignment="Center" Padding="10,4" BorderBrush="#CFD9DF" Background="White" Foreground="#344E5D">
        <ComboBoxItem Content="全部状态"/><ComboBoxItem Content="新增或更新"/><ComboBoxItem Content="已同步"/><ComboBoxItem Content="等待中"/><ComboBoxItem Content="其他状态"/>
       </ComboBox>
       <Button Grid.Column="2" Name="CheckVisible" Content="勾选筛选结果" Padding="12,5" ToolTip="仅勾选当前筛选结果中可以导入的会话"/>
      </Grid>
      <Grid Grid.Row="1" Background="#F4F7F9" Height="34" TextBlock.Foreground="{StaticResource Muted}" TextBlock.FontSize="12">
       <Grid.ColumnDefinitions><ColumnDefinition Width="*"/><ColumnDefinition Width="150"/><ColumnDefinition Width="110"/></Grid.ColumnDefinitions>
       <TextBlock Name="Total" Text="对话" VerticalAlignment="Center" Margin="17,0,0,0"/>
       <TextBlock Text="最近更新" Grid.Column="1" VerticalAlignment="Center"/>
       <TextBlock Text="目标状态" Grid.Column="2" VerticalAlignment="Center"/>
      </Grid>
      <Grid Grid.Row="2">
       <ListBox Name="Rows" BorderThickness="0" ScrollViewer.HorizontalScrollBarVisibility="Disabled" ScrollViewer.VerticalScrollBarVisibility="Visible" ScrollViewer.CanContentScroll="True" VirtualizingPanel.IsVirtualizing="True" VirtualizingPanel.VirtualizationMode="Recycling">
        <ListBox.ItemTemplate><DataTemplate><CheckBox Style="{StaticResource Pick}" Tag="{Binding Key}" IsEnabled="{Binding CanPick}" IsChecked="{Binding Picked, Mode=OneWay}" AutomationProperties.Name="{Binding Caption}"/></DataTemplate></ListBox.ItemTemplate>
       </ListBox>
       <StackPanel Name="Empty" VerticalAlignment="Center" HorizontalAlignment="Center" MaxWidth="500" IsHitTestVisible="False">
        <TextBlock Name="EmptyTitle" Text="正在读取…" FontSize="15" FontWeight="SemiBold" TextAlignment="Center"/>
        <TextBlock Name="EmptyHint" Margin="0,8,0,0" Foreground="{StaticResource Muted}" TextWrapping="Wrap" TextAlignment="Center"/>
       </StackPanel>
      </Grid>
      <Border Grid.Row="3" BorderBrush="{StaticResource Line}" BorderThickness="0,1,0,0" Padding="17,12">
       <DockPanel>
         <Button Name="Import" DockPanel.Dock="Right" MinWidth="118" MaxWidth="260" Content="导入所选" IsEnabled="False" Background="{StaticResource Teal}" BorderBrush="{StaticResource Teal}" Foreground="White" FontWeight="SemiBold" Padding="18,8">
          <Button.ContentTemplate><DataTemplate><TextBlock Text="{Binding}" TextTrimming="CharacterEllipsis"/></DataTemplate></Button.ContentTemplate>
         </Button>
        <Button Name="Clear" DockPanel.Dock="Right" Content="清空勾选" IsEnabled="False" Margin="0,0,9,0"/>
        <TextBlock Name="Picked" Text="已选 0 条" FontWeight="SemiBold" VerticalAlignment="Center" TextWrapping="Wrap"/>
       </DockPanel>
      </Border>
     </Grid>
    </Border>
   </Grid>
  </Grid>
  <DockPanel Grid.Row="2" Margin="23,4,23,13">
   <TextBlock DockPanel.Dock="Right" Foreground="{StaticResource Muted}" FontSize="12" Margin="12,0,0,0" Text="本机互转  ·  保留原对话"/>
   <TextBlock Name="Notice" Foreground="{StaticResource Muted}" FontSize="12" TextTrimming="CharacterEllipsis"/>
  </DockPanel>
 </Grid>
</Window>
'@
$window = [Windows.Markup.XamlReader]::Load([Xml.XmlNodeReader]::new($visual))
$window.Width = [Math]::Min($window.Width,[Windows.SystemParameters]::WorkArea.Width - 12)
$window.Height = [Math]::Min($window.Height,[Windows.SystemParameters]::WorkArea.Height - 18)
$ui = @{}
foreach ($element in $visual.SelectNodes('//*[@Name]')) {
 $control = $window.FindName($element.GetAttribute('Name'))
 if ($control) { $ui[$element.GetAttribute('Name')] = $control }
}
$sourceButtons = @{}
foreach ($id in $agentOrder) {
 $radio = [Windows.Controls.RadioButton]::new()
 $radio.Style = $window.FindResource('Source')
 $radio.Tag = $id
 $label = [Windows.Controls.TextBlock]::new()
 $label.Text = $agentNames[$id]
 $label.TextTrimming = 'CharacterEllipsis'
 $radio.Content = $label
 $radio.ToolTip = $label.Text
 [Windows.Automation.AutomationProperties]::SetName($radio, $label.Text)
 [Windows.Automation.AutomationProperties]::SetAutomationId($radio, $id+'-source')
 [void]$ui.Sources.Children.Add($radio)
 $sourceButtons[$id] = $radio
}
$sourceButtons[$firstSource].IsChecked = $true
$ui.AgentName.Text = $agentNames[$firstSource]
$badges = @{
  new=@('未导入','#E7EFFF','#2D559D');changed=@('有更新','#FFF0D8','#8A5007');synced=@('已同步','#E2F3ED','#126A51')
  pending=@('等待中','#FDF2D8','#895300');removed=@('已移出','#EEF1F4','#55697A');empty=@('无正文','#EEF1F4','#55697A');error=@('读取失败','#FFE9E8','#A03734')
}
$s = @{
 source=$firstSource; loaded=$false; automatic=$false; paused=$false; busy=$false; running=$false; selected=@{}; data=@(); shown=@()
 target='codex'; updatingTargets=$false; lastCopies=@(); batchCopies=[Collections.Generic.List[object]]::new(); cwd=''
 request=''; process=$null; next=[Collections.Generic.Queue[string]]::new(); totals=@{}; message=''; warning=$false; fake=@{}; calls=[Collections.Generic.List[string]]::new()
}
if ($SelfTest) { $s.fake[$firstSource] = $agentAuto[$firstSource] }
$timer = [Windows.Threading.DispatcherTimer]::new()
$timer.Interval = [TimeSpan]::FromMilliseconds(110)
if (-not $SelfTest) {
 $engine = Join-Path $PSScriptRoot 'engine'
 $settings = Get-Content -LiteralPath (Join-Path $engine 'settings.json') -Raw -Encoding UTF8 | ConvertFrom-Json
 $runtime = $settings.node
 if (-not $runtime -or -not (Test-Path -LiteralPath $runtime -PathType Leaf)) { throw '请检查 Node.js 是否已安装，并更新 engine/settings.json 中的 node 路径。' }
 $s.cwd = $settings.cwd
 $ui.Workspace.Text = $s.cwd
 $ui.Workspace.ToolTip = $s.cwd
 $worker = Join-Path $engine 'sync.mjs'
}
function Format-PanelDate($value) {
 if (-not $value) { return '—' }
 if ($RenderDemo) { return [string]$value }
 try { return ([datetimeoffset]$value).ToLocalTime().ToString('yyyy-MM-dd HH:mm') } catch { return '—' }
}
function Write-PanelNote([string]$message,[bool]$warn=$false) {
 $ui.Notice.Text=$message; $ui.Notice.ToolTip=$message
 $ui.Notice.Foreground=if($warn){'#A34E17'}else{'#425E71'}
}
function Get-PanelIssue($result) {
 foreach($entry in $result.issues){
  $code=[string]$entry
  if($code -cmatch '^[a-zA-Z0-9_-]{1,52}$'){return '  ·  '+$code}
 }
 return ''
}
function Save-PanelCopies {
 if(-not $s.batchCopies.Count){return}
 $s.lastCopies=$s.batchCopies.ToArray()
 $ui.Results.Content='续聊方式 ('+$s.lastCopies.Count+')'
 $ui.Results.ToolTip='上次复制到 '+$s.lastCopies[0].App+' 的结果，仅在本次打开面板期间保留。'
 $ui.Results.Foreground='#086C63';$ui.Results.BorderBrush='#8ACBC2'
 $ui.Results.IsEnabled=$true
}
function Show-PanelCopies {
 if(-not $s.lastCopies.Count){return}
 [xml]$content=@'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" Title="上次复制的对话" Width="670" SizeToContent="Height" WindowStartupLocation="CenterOwner" ShowInTaskbar="False" ResizeMode="NoResize" Background="White" Foreground="#182B3B" FontFamily="Microsoft YaHei UI, Segoe UI" FontSize="13">
 <StackPanel Margin="23,21">
  <TextBlock Name="Route" FontSize="17" FontWeight="SemiBold" TextWrapping="Wrap"/>
  <ComboBox Name="Copies" AutomationProperties.Name="已复制的对话" Margin="0,14,0,0" DisplayMemberPath="Caption" Padding="9,6" IsTextSearchEnabled="True"/>
  <TextBlock Name="Instruction" TextWrapping="Wrap" Margin="0,19,0,7"/>
  <DockPanel>
   <Button DockPanel.Dock="Right" Name="CopyResume" Content="复制命令" Padding="12,5" Margin="10,0,0,0" VerticalAlignment="Top"/>
   <TextBox Name="Resume" IsReadOnly="True" BorderBrush="#CCD9E0" Padding="8,6" Background="#F4F7F9" TextWrapping="Wrap" MaxHeight="88" VerticalScrollBarVisibility="Auto"/>
  </DockPanel>
  <TextBlock Text="本机会话文件" Margin="0,16,0,7"/>
  <DockPanel>
   <Button DockPanel.Dock="Right" Name="CopyFile" Content="复制路径" Padding="12,5" Margin="10,0,0,0" VerticalAlignment="Top"/>
   <TextBox Name="FilePath" IsReadOnly="True" BorderBrush="#CCD9E0" Padding="8,6" Background="#F4F7F9" TextWrapping="Wrap" MaxHeight="88" VerticalScrollBarVisibility="Auto"/>
  </DockPanel>
  <DockPanel Margin="0,19,0,0">
   <Button DockPanel.Dock="Right" Content="关闭" Width="80" Height="31" IsCancel="True"/>
   <TextBlock Name="CopyHint" VerticalAlignment="Center" Foreground="#086C63" FontSize="12" TextWrapping="Wrap" Margin="0,0,8,0"/>
  </DockPanel>
 </StackPanel>
</Window>
'@
 $dialog=[Windows.Markup.XamlReader]::Load([Xml.XmlNodeReader]::new($content))
 $dialog.Owner=$window
 $controls=@{}
 foreach($el in $content.SelectNodes('//*[@Name]')){$name=$el.GetAttribute('Name');$controls[$name]=$dialog.FindName($name)}
 $first=$s.lastCopies[0]
 $controls.Route.Text=$first.Origin+'  →  '+$first.App+'   ·   共 '+$s.lastCopies.Count+' 条'
 if($first.TargetId -eq 'dsh'){
  $controls.Instruction.Text='在 '+$first.App+' 中打开副本'
  $controls.CopyResume.Content='复制提示'
 }elseif($first.TargetId -notin 'gemini','pi','claude'){
  $controls.Instruction.Text='请根据下方提示，在 '+$first.App+' 中打开副本。'
  $controls.CopyResume.Content='复制提示'
 }else{
  $controls.Instruction.Text='安装并配置好 '+$first.App+' 后，在 '+$first.Workspace+' 的终端中运行续聊命令。'
 }
 $controls.Copies.Add_SelectionChanged({
  $row=$controls.Copies.SelectedItem
  $controls.Resume.Text=$row.Resume;$controls.FilePath.Text=$row.File
  $controls.CopyResume.IsEnabled=[bool]$row.Resume;$controls.CopyFile.IsEnabled=[bool]$row.File
  $controls.CopyHint.Text='在其他应用中继续对话时，历史消息可能会发送给该应用的模型服务。'
 })
 foreach($button in $controls.CopyResume,$controls.CopyFile){
  $button.Add_Click({param($sender,$eventArgs)
   $value=if($sender -eq $controls.CopyResume){$controls.Resume.Text}else{$controls.FilePath.Text}
   try{if($value -and -not $SelfTest){[Windows.Clipboard]::SetText($value)};$controls.CopyHint.Text='已复制到剪贴板。'}
   catch{$controls.CopyHint.Text='剪贴板暂时不可用，可在文本框里选中文字后按 Ctrl + C。'}
  })
 }
 $controls.Copies.ItemsSource=$s.lastCopies;$controls.Copies.SelectedIndex=0
 if($SelfTest){
  Assert-Panel ($controls.Resume.Text -eq $first.Resume -and $controls.FilePath.Text -eq $first.File) 'inspect copy result without accessing the clipboard'
  $controls.Copies.SelectedIndex=$s.lastCopies.Count-1
  Assert-Panel ($controls.Resume.Text -eq $s.lastCopies[-1].Resume -and $controls.FilePath.Text -eq $s.lastCopies[-1].File) 'switch copy result'
  $dialog.Close();return
 }
 [void]$dialog.ShowDialog()
}
function Update-PanelCounter {
 $hidden=$s.selected.Count
 $available=0
 foreach ($entry in $s.shown) { if ($s.selected.ContainsKey($entry.Key)){ $hidden-- } elseif($entry.CanPick){$available++} }
 $ui.Picked.Text='已选 '+$s.selected.Count+' 条'
 if ($hidden -gt 0) { $ui.Picked.Text+='  ·  包含筛选外 '+$hidden+' 条' }
 $ui.CheckVisible.IsEnabled=$available -gt 0 -and -not $s.busy
 $ui['Clear'].IsEnabled=$s.selected.Count -gt 0 -and -not $s.busy
 $ui.Import.IsEnabled=$s.selected.Count -gt 0 -and -not $s.busy -and $s.loaded
}
function Update-PanelRows {
 $term=$ui.Search.Text.Trim()
 $ui.SearchHint.Visibility=if($ui.Search.Text.Length){'Collapsed'}else{'Visible'}
 $filterIndex=$ui.Filter.SelectedIndex
 $s.shown=@(foreach($entry in $s.data){
  if($term -and $entry.Caption.IndexOf($term,[StringComparison]::OrdinalIgnoreCase) -lt 0){continue}
  if(($filterIndex -eq 1 -and $entry.State -notin 'new','changed') -or ($filterIndex -eq 2 -and $entry.State -ne 'synced') -or ($filterIndex -eq 3 -and $entry.State -ne 'pending') -or ($filterIndex -eq 4 -and $entry.State -in 'new','changed','pending','synced')){continue}
  $entry.Picked=$s.selected.ContainsKey($entry.Key)
  $entry
 })
 $ui.Rows.ItemsSource=$s.shown
 $ui.Total.Text='对话标题  ·  '+$s.shown.Count+' 条'
 $ui.Empty.Visibility=if($s.shown.Count){'Collapsed'}else{'Visible'}
 if(-not $s.loaded){$ui.EmptyTitle.Text='正在读取…';$ui.EmptyHint.Text=''}
 elseif($s.data.Count){$ui.EmptyTitle.Text='找不到匹配的对话';$ui.EmptyHint.Text='试试其他标题，或将状态切回「全部状态」。'}
 elseif($s.source -eq 'codex' -and $ui.AllProjects.IsChecked){$ui.EmptyTitle.Text='没有可列出的 Codex 对话';$ui.EmptyHint.Text='已包括本机其他项目，只显示未归档的主对话。'}
 else { $ui.EmptyTitle.Text='当前工作区没有可列出的对话'; $ui.EmptyHint.Text=if($s.source -eq 'codex'){'可勾选「包含其他项目」来查找其他工作区的对话。'}else{'只读取本机 '+$agentNames[$s.source]+' 在该工作区的记录。'} }
 Update-PanelCounter
}
function Test-PanelAutoRoute {
 return ($s.target -eq 'codex' -and $s.source -ne 'codex' -and $agentAuto[$s.source])
}
function Set-PanelBusy([bool]$value) {
 $s.busy=$value
 foreach($key in 'Refresh','Verify','Sources','Target','Filters','Rows','AllProjects'){ $ui[$key].IsEnabled=-not $value }
 $ui.Results.IsEnabled=$s.lastCopies.Count -gt 0 -and -not $value
 $ui.ModeSwitch.IsEnabled=(Test-PanelAutoRoute) -and $s.loaded -and -not $value
 Update-PanelCounter
}
function Set-PanelModeDisplay {
 $toCodex=$s.target -eq 'codex'
 $allowAuto=Test-PanelAutoRoute
 $ui.ModePanel.Visibility=if($allowAuto){'Visible'}else{'Collapsed'}
 $ui.ManualOnly.Visibility=if($allowAuto){'Collapsed'}else{'Visible'}
 $ui.AllProjects.Visibility=if($s.source -eq 'codex'){'Visible'}else{'Collapsed'}
 $ui.GroupInfo.Visibility=if($toCodex -and $ui.GroupInfo.Text){'Visible'}else{'Collapsed'}
 $ui.Import.Content=if($toCodex){'导入 Codex'}else{'复制到 '+$agentNames[$s.target]}
 $ui.Import.ToolTip=$ui.Import.Content
 $ui.Filter.Items[2].Content=if($toCodex){'已同步'}else{'已复制'}
 $ui.Auto.IsChecked=$allowAuto -and $s.loaded -and $s.automatic
 $ui.Manual.IsChecked=$s.loaded -and -not $ui.Auto.IsChecked
 if(-not $s.loaded){$ui.ModeHint.Text='正在读取此来源的设置…';return}
 $ui.Health.Text=if($s.paused){'Codex 抓取已暂停'}elseif($s.running){'Codex 监听中'}else{'Codex 监听未运行'}
 $ui.HealthDot.Fill=if($s.paused -or -not $s.running){'#E09233'}else{'#0C947C'}
 if(-not $toCodex){
  $ui.ModeHint.Text='副本保存在 '+$agentNames[$s.target]+' 的 '+$s.cwd+' 工作区。仅复制勾选的对话，完成后点「续聊方式」查看打开方法。'
  return
 }
 $ui.ModeHint.Text=if(-not $allowAuto){'此来源仅支持手动选择。勾选对话后即可导入 Codex。'}elseif($s.paused){'所有来源的自动抓取已暂停，仍可手动勾选。'}elseif(-not $s.automatic){'仅导入下方勾选的对话，不在后台抓取此来源。'}elseif(-not $s.running){'已开启自动抓取。请在安装目录运行 .\manage.ps1 start 启动监听。'}else{'自动导入已完成的对话及后续更新，也可勾选并立即导入。'}
}
function Set-PanelCatalog($result) {
 if($result.source -ne $s.source -or $null -eq $result.automatic -or ($result.target -and $result.target -ne $s.target)){throw 'catalog'}
 $s.loaded=$true; $s.automatic=(Test-PanelAutoRoute) -and [bool]$result.automatic; $s.paused=[bool]$result.paused; $s.running=[bool]$result.running
 $s.cwd=[string]$result.cwd
 $ui.AgentName.Text=$agentNames[$s.source];$ui.Workspace.Text=$s.cwd;$ui.Workspace.ToolTip=$s.cwd
 $ui.GroupInfo.Text=if($result.group){'分区  '+$result.group}else{''}
 $ui.ScanLabel.Text=if(Test-PanelAutoRoute){'最近扫描'}else{'本次读取'}
 $ui.LastScan.Text=if((Test-PanelAutoRoute) -or $SelfTest){Format-PanelDate $result.lastScan}else{Format-PanelDate ([datetimeoffset]::Now)}
 $kept=@{}
 $s.data=@(foreach ($item in $result.items) {
  $state=[string]$item.status; if(-not $badges.ContainsKey($state)){$state='error'}
  $colors=$badges[$state];$id=[string]$item.key
  $eligible=($item.selectable -eq $true -and $id -cmatch '^[a-f0-9]{64}$')
  if($eligible -and $s.selected.ContainsKey($id)){ $kept[$id]=$true }
  $label=([string]$item.title -replace '[\x00-\x1F]+',' ').Trim()
  if(-not $label){$label='未命名对话'}
  $badge=if($s.target -ne 'codex' -and $state -eq 'synced'){'已复制'}elseif($s.target -ne 'codex' -and $state -eq 'new'){'未复制'}else{$colors[0]}
  [pscustomobject]@{Key=$id;Caption=$label;Stamp=(Format-PanelDate $item.updated);State=$state;CanPick=$eligible;Picked=$false;Badge=$badge;Tone=$colors[1];Ink=$colors[2];Order=([string]$item.updated)}
 })
 $s.data=@($s.data | Sort-Object Order -Descending);$s.selected=$kept
 Set-PanelModeDisplay;Update-PanelRows
 if($result.issues.Count -gt 0){
  if(-not $s.data.Count){$ui.EmptyTitle.Text='无法读取此来源';$ui.EmptyHint.Text='请检查客户端的本地会话目录，再点「刷新」。'}
  Write-PanelNote ($s.message+'  读取时遇到 '+$result.issues.Count+' 个问题。请稍后刷新。'+(Get-PanelIssue $result)) $true
 }elseif($s.message){Write-PanelNote $s.message $s.warning}
 elseif($s.source -eq 'codex' -and $ui.AllProjects.IsChecked){Write-PanelNote '其他项目的标题前会显示项目名。请确认勾选范围，原项目和工作文件会保留在原位。'}
 else{Write-PanelNote '可点击整行多选。已导入且内容没有变化的对话会自动跳过。'}
 $s.message='';$s.warning=$false
}
function Stop-PanelRequest([string]$reason) {
 if($s.request -eq 'catalog' -and $s.message){$reason=$s.message+'  ·  '+$reason}
 $s.next.Clear();$s.warning=$false;$s.message=''
 if($s.request -eq 'select'){Save-PanelCopies}
 if($s.request -eq 'catalog'){
  if(-not $s.loaded){$ui.EmptyTitle.Text='暂时无法读取会话';$ui.EmptyHint.Text='稍后点「刷新」重试。';$ui.ModeHint.Text='尚未读取此来源的设置。'}
 }
 Set-PanelBusy $false;Write-PanelNote $reason $true
}
function Complete-PanelRequest($result) {
 if($result.busy -or 'busy' -in $result.issues){Stop-PanelRequest '后台正在扫描。请稍后刷新并重试。';return}
 $errors=[int]$result.issues.Count
 if($errors -and $null -eq $result.source -and $null -eq $result.created){Stop-PanelRequest ('操作未完成，请刷新再试。'+(Get-PanelIssue $result));return}
 switch($s.request){
  'catalog' {Set-PanelCatalog $result;Set-PanelBusy $false;return}
  'auto' {
   if($errors -or $null -eq $result.automatic){Stop-PanelRequest '未能确认模式变更，请刷新后重试。';return}
   $s.automatic=[bool]$result.automatic;$s.paused=[bool]$result.paused;Set-PanelModeDisplay
   $s.message=$agentNames[$s.source]+$(if($s.automatic){' 已开启自动抓取。'}else{' 已切换为手动选择。已导入的对话会保留。'})
  }
  'select' {
   if($null -eq $result.created){Stop-PanelRequest '导入未完成，请刷新后重试。';return}
   foreach($k in 'created','appended','branched','unchanged','skipped','pending'){$s.totals[$k]+=[int]$result.$k}
   $s.totals.issues+=$errors
   if($s.target -ne 'codex'){
    foreach($item in $result.results){
     if(-not $item.file -and -not $item.resume){continue}
     $name=([string]$item.title -replace '[\x00-\x1F]+',' ').Trim()
     if(-not $name){$name=[string]$item.id}
     $s.batchCopies.Add([pscustomobject]@{Origin=$agentNames[$s.source];App=$agentNames[$s.target];TargetId=$s.target;Workspace=$s.cwd;Caption=([string]($s.batchCopies.Count+1)+'  ·  '+$name);Resume=[string]$item.resume;File=[string]$item.file})
    }
   }
   if(-not $errors -and $s.next.Count){Start-PanelBatch;return}
   $s.next.Clear();$a=$s.totals
   if($a.issues -eq 0 -and $a.pending -eq 0){$s.selected.Clear()}
   $s.warning=$a.issues -gt 0
   if($s.target -ne 'codex'){
    Save-PanelCopies
    $s.message='{0}  ·  新增 {1}  ·  已有 {2}  ·  跳过 {3}  ·  等待 {4}  ·  问题 {5}' -f $agentNames[$s.target],$a.created,$a.unchanged,$a.skipped,$a.pending,$a.issues
    if($s.batchCopies.Count){$s.message+='  ·  点右上角「续聊方式」查看结果'}
   }else{
    $s.message='新增 {0}（含分叉 {1}）  ·  追加 {2}  ·  无变化 {3}  ·  跳过 {4}  ·  等待 {5}  ·  问题 {6}' -f $a.created,$a.branched,$a.appended,$a.unchanged,$a.skipped,$a.pending,$a.issues
   }
   if($errors){$s.message+=(Get-PanelIssue $result)}
  }
  'verify' {
   if($null -eq $result.tracked){Stop-PanelRequest '回读未完成，请稍后重试。';return}
   $s.warning=$errors -gt 0
   $s.message='回读一致 {0}/{1}  ·  项目内 {2}  ·  已变更并保留 {3}  ·  问题 {4}' -f $result.verified,$result.tracked,$result.inProject,([int]$result.diverged),$errors
  }
 }
 Start-PanelRequest 'catalog'
}
function Get-PanelMock([string]$command,[string]$paramsText) {
 if(-not $SelfTest){throw 'mock disabled'}
 $s.calls.Add($command+' '+$paramsText)
 switch($command){
  'catalog' {
   if ($RenderDemo) {
    # Fixed, fictional titles and wall-clock times. No client, workspace or environment lookup.
    $titles = '为阅读清单添加标签筛选','整理示例数据和导入规则','检查移动端的书摘排版','给搜索结果加上关键词高亮','设计书籍详情页','补全分类导航的键盘操作','梳理阅读进度的保存逻辑'
    $states = 'new','changed','synced','pending','new','synced','synced'
    $times = '15:40','15:18','14:52','14:35','11:12','10:48','09:26'
    $list = @(for ($i=0; $i -lt $titles.Count; $i++) {
     [pscustomobject]@{key=($i+1).ToString('x64'); title=$titles[$i]; updated='2026-05-18 '+$times[$i]; status=$states[$i]; selectable=($states[$i] -ne 'pending')}
    })
    return @{source=$s.source;target=$s.target;automatic=$true;running=$true;paused=$false;group='DSH · bookshelf';cwd='C:\Projects\bookshelf';lastScan='2026-05-18 15:41';items=$list;issues=@()}
   }
   $i=0
   $list=@(foreach($state in ('new','changed','synced','pending','empty','removed','error')){
    $i++;[pscustomobject]@{key=$i.ToString('x64');title=@('','梳理项目结构和依赖关系','生成数据分析报告','设置代码风格','检查新的对话','空白会话','移出项目的对话','暂时无法读取的对话')[$i];updated='2026-05-18T12:0'+(8-$i)+':00Z';status=$state;selectable=$i -lt 4}
   })
   return @{source=$s.source;target=$s.target;automatic=((Test-PanelAutoRoute) -and $s.fake[$s.source]);running=$true;paused=$false;group=$agentNames[$s.source]+' · demo';cwd='C:\Projects\demo';lastScan='2026-05-18T12:30:00Z';items=$list;issues=@()}
  }
  'auto' { $s.fake[$s.source]=$paramsText.EndsWith(' on');return @{automatic=$s.fake[$s.source];paused=$false;issues=@()} }
  'verify' {return @{verified=2;tracked=2;diverged=0;inProject=2;issues=@()}}
  'select' {
   if($s.target -eq 'codex'){return @{created=1;appended=1;unchanged=0;pending=0;issues=@()}}
   $copies=@(foreach($key in $paramsText.Split(' ')[1].Split(',')){
    [pscustomobject]@{id=$key;title=('模拟条目 '+$key.Substring(60));file=('C:\test\'+$key+'.jsonl');resume=($s.target+' --resume '+$key)}
   })
   return @{created=$copies.Count;unchanged=0;pending=0;issues=@();results=$copies}
  }
 }
}
function Start-PanelRequest([string]$command,[string]$paramsText='') {
 if($command -in 'catalog','select'){
  if($s.source -eq $s.target -or -not $agentNames.ContainsKey($s.target)){Stop-PanelRequest '请重新选择目标。';return}
  $origin=if($s.source -eq 'codex' -and $ui.AllProjects.IsChecked){'codexall'}else{$s.source}
  $paramsText=if($command -eq 'catalog'){$origin+' '+$s.target}else{$origin+' '+$paramsText+' '+$s.target}
 }
 $s.request=$command;Set-PanelBusy $true
 Write-PanelNote (@{catalog='正在读取当前来源…';auto='正在更新此来源的抓取模式…';select='正在导入勾选的会话…';verify='正在从 Codex 回读所有导入副本…'}[$command])
 try {
  if($command -notin 'catalog','verify','auto','select' -or $paramsText -cnotmatch '\A[a-z0-9, -]*\z'){throw 'arguments'}
  if($command -eq 'auto' -and -not (Test-PanelAutoRoute)){throw 'manual route'}
  if($SelfTest){$fakeResult=Get-PanelMock $command $paramsText; Complete-PanelRequest $fakeResult;return}
  $psi=[Diagnostics.ProcessStartInfo]::new()
  $psi.FileName=$runtime;$psi.WorkingDirectory=$engine
  $psi.Arguments='"'+$worker+'" '+$command+' '+$paramsText
  $psi.UseShellExecute=$false;$psi.CreateNoWindow=$true;$psi.WindowStyle='Hidden'
  $psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true
  $psi.StandardOutputEncoding=[Text.UTF8Encoding]::new($false);$psi.StandardErrorEncoding=$psi.StandardOutputEncoding
  $proc=[Diagnostics.Process]::Start($psi)
  $s.process=$proc;$s.outTask=$proc.StandardOutput.ReadToEndAsync();$s.errTask=$proc.StandardError.ReadToEndAsync()
  $timer.Start()
 }catch{if($SelfTest){throw};Stop-PanelRequest '无法启动本机同步程序，请检查程序目录与 Node.js。'}
}
$timer.Add_Tick({
 $proc=$s.process
 if(-not $proc -or -not $proc.HasExited -or -not $s.outTask.IsCompleted -or -not $s.errTask.IsCompleted){return}
 $timer.Stop();$s.process=$null
 try{
  $raw=$s.outTask.Result.Trim()
  if($raw -eq 'Scan in progress'){Stop-PanelRequest '后台正在扫描。请稍后刷新并重试。';return}
  if(-not $raw){throw 'no output'}
  $result=$raw|ConvertFrom-Json
  if($proc.ExitCode -ne 0 -and -not $result.issues.Count){throw 'worker failed'}
  Complete-PanelRequest $result
 }catch{Stop-PanelRequest '操作未完成。请先刷新状态，确认结果后再重试。'}finally{$proc.Dispose()}
})
function Start-PanelBatch {
 $ids=New-Object Collections.Generic.List[string]
 while($s.next.Count -and $ids.Count -lt 200){$ids.Add($s.next.Dequeue())}
 if($ids.Count){Start-PanelRequest 'select' ($ids -join ',')}
}
function Reset-PanelRoute {
 $s.data=@();$s.selected.Clear();$s.loaded=$false;$s.message='';$s.warning=$false
 $ui.AgentName.Text=$agentNames[$s.source];$ui.GroupInfo.Text='';$ui.LastScan.Text='—'
 $ui.Search.Clear();$ui.Filter.SelectedIndex=0;Set-PanelModeDisplay;Update-PanelRows
 Start-PanelRequest 'catalog'
}
function Set-PanelTargets {
 $s.updatingTargets=$true
 try{
  $s.target=if($s.source -eq 'codex'){$fromCodex}else{'codex'}
  $ui.Target.ItemsSource=@(foreach($id in $agentOrder){
   if($id -ne $s.source){[pscustomobject]@{Key=$id;Label=$agentNames[$id]}}
  })
  $ui.Target.SelectedValue=$s.target
 }finally{$s.updatingTargets=$false}
}
function Switch-PanelSource([string]$newSource) {
 if($s.busy -or $newSource -eq $s.source -or -not $agentNames.ContainsKey($newSource)){return}
 $ui.AllProjects.IsChecked=$false
 $s.source=$newSource
 Set-PanelTargets;Reset-PanelRoute
}
function Switch-PanelAuto([bool]$on) {
 Set-PanelModeDisplay
 if(-not (Test-PanelAutoRoute) -or $s.busy -or -not $s.loaded -or ($s.automatic -eq $on -and -not ($on -and $s.paused))){return}
 if($on -and -not $SelfTest){
  $prompt='开启后，将把 '+$agentNames[$s.source]+' 在 '+$s.cwd+' 中全部已完成的主对话及后续更新导入 Codex。勾选范围只用于手动导入。'
  if($s.paused){$prompt+=' 全局暂停也将解除，其他已开启的来源将一并恢复。'}
  $prompt+=' 是否开启？'
  if([Windows.MessageBox]::Show($window,$prompt,'开启自动抓取','YesNo','Question','No') -ne 'Yes'){return}
 }
 $flag=if($on){'on'}else{'off'}
 Start-PanelRequest 'auto' ($s.source+' '+$flag)
}
Set-PanelTargets
foreach($radio in $ui.Sources.Children){$radio.Add_Checked({param($sender,$eventArgs) Switch-PanelSource ([string]$sender.Tag)})}
$ui.Target.Add_SelectionChanged({
 if($s.updatingTargets -or $s.busy){return}
 # Windows PowerShell 5.1 raises SelectionChanged before SelectedValue updates.
 $id=[string]$ui.Target.SelectedItem.Key
 if($id -eq $s.target -or $id -eq $s.source -or -not $agentNames.ContainsKey($id)){return}
 $s.target=$id;Reset-PanelRoute
})
$ui.AllProjects.Add_Click({if($s.source -eq 'codex' -and -not $s.busy){Reset-PanelRoute}})
$ui.Results.Add_Click({Show-PanelCopies})
$ui.Auto.Add_Click({Switch-PanelAuto $true});$ui.Manual.Add_Click({Switch-PanelAuto $false})
$ui.Search.Add_TextChanged({Update-PanelRows});$ui.Filter.Add_SelectionChanged({Update-PanelRows})
$ui.Rows.AddHandler([Windows.Controls.Primitives.ButtonBase]::ClickEvent,[Windows.RoutedEventHandler]{
 param($sender,$eventArgs)
 $box=$eventArgs.OriginalSource
 if($box -isnot [Windows.Controls.CheckBox] -or $s.busy -or -not $box.DataContext.CanPick){return}
 $box.DataContext.Picked=[bool]$box.IsChecked
 if($box.IsChecked){$s.selected[$box.Tag]=$true}else{$s.selected.Remove($box.Tag)}
 Update-PanelCounter
})
$ui.CheckVisible.Add_Click({foreach($entry in $s.shown){if($entry.CanPick){$s.selected[$entry.Key]=$true}};Update-PanelRows})
$ui['Clear'].Add_Click({$s.selected.Clear();Update-PanelRows})
$ui.Refresh.Add_Click({Start-PanelRequest 'catalog'})
$ui.Verify.Add_Click({Start-PanelRequest 'verify'})
$ui.Import.Add_Click({
 if(-not $s.selected.Count -or $s.busy -or -not $s.loaded -or $s.target -eq $s.source -or $ui.Target.SelectedValue -ne $s.target){return}
 if($s.target -ne 'codex' -and -not $SelfTest){
  $question='将 '+$agentNames[$s.source]+' 的对话复制到 '+$agentNames[$s.target]+' 的 '+$s.cwd+' 工作区？'
  $question+=[Environment]::NewLine+$ui.Picked.Text+[Environment]::NewLine+[Environment]::NewLine
  $question+='只生成本机副本，保留原对话。在目标应用中续聊时，历史消息可能会发送给该应用的模型服务。'
  if([Windows.MessageBox]::Show($window,$question,'确认复制','YesNo','Question','No') -ne 'Yes'){return}
 }
 $s.batchCopies.Clear()
 $s.next.Clear();foreach($id in $s.selected.Keys){$s.next.Enqueue($id)}
 $s.totals=@{created=0;appended=0;branched=0;unchanged=0;pending=0;issues=0;skipped=0}
 Start-PanelBatch
})
$window.Add_Closing({param($sender,$eventArgs)
 if($s.busy -and $s.request -eq 'select'){$eventArgs.Cancel=$true;Write-PanelNote '请等本次导入完成后再关闭。' $true;return}
 $timer.Stop()
})
if($SelfTest){
 function Assert-Panel([bool]$condition,[string]$name){if(-not $condition){throw ('Panel check failed - '+$name)};Write-Output ('PASS '+$name)}
 function Invoke-PanelClick($control){$control.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent,$control))}
 function Find-PanelCheckBox($element){
  if($element -is [Windows.Controls.CheckBox]){return $element}
  for($j=0;$j -lt [Windows.Media.VisualTreeHelper]::GetChildrenCount($element);$j++){
   $found=Find-PanelCheckBox ([Windows.Media.VisualTreeHelper]::GetChild($element,$j));if($found){return $found}
  }
 }
 Start-PanelRequest 'catalog'
 $window.ShowInTaskbar=$false;$window.ShowActivated=$false;$window.WindowStartupLocation='Manual';$window.Left=-28000;$window.Top=-28000
 if ($RenderDemo) {
  $window.Width=1088; $window.Height=756
  $window.WindowStyle='None'; $window.ResizeMode='NoResize'
  [Windows.Media.TextOptions]::SetTextFormattingMode($window,'Ideal')
  [Windows.Media.TextOptions]::SetTextRenderingMode($window,'Grayscale')
 }
 $window.Show();$window.UpdateLayout()
 try{
  if ($RenderDemo) {
   foreach ($item in $s.data[0..1]) { $s.selected[$item.Key]=$true }
   Update-PanelRows
   $window.UpdateLayout()
   # Render the content visual directly. Never capture the desktop or other windows.
   $content = $window.Content
   $bitmap = [Windows.Media.Imaging.RenderTargetBitmap]::new([int]($content.ActualWidth*2),[int]($content.ActualHeight*2),192,192,[Windows.Media.PixelFormats]::Pbgra32)
   $bitmap.Render($content)
   $encoder = [Windows.Media.Imaging.PngBitmapEncoder]::new()
   $encoder.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($bitmap))
   [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($DemoPath))
   $stream=[IO.File]::Create($DemoPath)
   try { $encoder.Save($stream) } finally { $stream.Dispose() }
   Write-Output 'PASS demo PNG rendered from fictional data'
   return
  }
  $expectedAgents = @($registry.agents | Where-Object { $_.enabled -ne $false })
  $count = $expectedAgents.Count
  Assert-Panel ($ui.Sources.Children.Count -eq $count -and ($ui.Sources.Children.Tag -join ',') -ceq ($expectedAgents.id -join ',')) ('enabled sources in registry order: '+$count)
  Assert-Panel ($s.calls.Count -eq 1 -and $s.calls[0] -eq ('catalog '+$firstSource+' codex') -and $ui.Auto.IsChecked -eq $agentAuto[$firstSource] -and $ui.Rows.Items.Count -eq 7 -and -not $ui.Import.IsEnabled) 'startup reads only the default source, zero selected'
  $pick=Find-PanelCheckBox $ui.Rows
  Assert-Panel ($null -ne $pick -and $pick.IsEnabled -and $pick.Tag.Length -eq 64 -and -not $pick.IsChecked) 'row binding'
  $pick.IsChecked=$true;Invoke-PanelClick $pick
  Assert-Panel ($s.selected.Count -eq 1 -and $ui.Import.IsEnabled) 'select one by clicking row'
  if ($agentAuto[$firstSource]) {
   Invoke-PanelClick $ui.Manual
   Assert-Panel ($ui.Manual.IsChecked -and -not $s.automatic -and $s.calls.Contains('auto '+$firstSource+' off')) 'switch to manual'
  }
  $ui.Search.Text='数据';Assert-Panel ($s.shown.Count -eq 1) 'title search'
  Invoke-PanelClick $ui.CheckVisible
  Assert-Panel ($s.selected.Count -eq 2 -and $ui.Picked.Text.Contains('筛选外 1')) 'retain filtered selections'
  $ui.Search.Text='';$ui.Filter.SelectedIndex=1;Assert-Panel ($s.shown.Count -eq 2) 'status filter'
  Invoke-PanelClick $ui.Import
  $payload=@($s.calls|Where-Object {$_ -like ('select '+$firstSource+' *')})
  Assert-Panel ($payload.Count -eq 1 -and $payload[0].Split(',').Count -eq 2 -and $payload[0].EndsWith(' codex') -and $s.selected.Count -eq 0) 'send only two selected IDs, clear after success'
  if ($agentAuto[$firstSource]) {
   Invoke-PanelClick $ui.Auto;Assert-Panel ($ui.Auto.IsChecked -and $s.fake[$firstSource]) 'switch default source back to auto'
  }
  foreach($modeButton in $ui.Sources.Children){
   if($modeButton.Tag -eq $firstSource){continue}
   $modeButton.IsChecked=$true;Invoke-PanelClick $modeButton
   Assert-Panel ($s.source -eq $modeButton.Tag -and $ui.Manual.IsChecked -and $s.automatic -eq $false -and $s.selected.Count -eq 0) ('manual only '+$modeButton.Tag)
  }
  Invoke-PanelClick $ui.CheckVisible;Assert-Panel ($s.selected.Count -eq 3) 'selectable rows only'
  Invoke-PanelClick $ui['Clear'];Assert-Panel ($s.selected.Count -eq 0) 'clear selection'
  Invoke-PanelClick $ui.Verify;Assert-Panel ($ui.Notice.Text.Contains('2/2') -and -not $s.busy) 'readback summary'
  $window.Width=$window.MinWidth;$window.Height=$window.MinHeight
  $directions=@{}
  foreach($radio in $ui.Sources.Children){
   $radio.IsChecked=$true;Invoke-PanelClick $radio
   $origin=[string]$radio.Tag
   $default=if($origin -eq 'codex'){$fromCodex}else{'codex'}
   $destinations = @($expectedAgents.id | Where-Object { $_ -ne $origin })
   Assert-Panel ($s.target -eq $default -and $ui.Target.SelectedValue -eq $default -and $ui.Target.Items.Count -eq ($count-1) -and ($ui.Target.ItemsSource.Key -join ',') -ceq ($destinations -join ',')) ('destinations from '+$origin)
   if($origin -eq 'codex'){
    Assert-Panel (-not $ui.AllProjects.IsChecked -and $s.calls[-1] -eq ('catalog codex '+$fromCodex)) 'Codex defaults to the current workspace only'
    Invoke-PanelClick $ui.CheckVisible;Invoke-PanelClick $ui.Import
    Assert-Panel ($s.calls[-2] -match ('^select codex [a-f0-9,]+ '+$fromCodex+'$')) 'workspace only transfer'
    Invoke-PanelClick $ui.CheckVisible
    $ui.AllProjects.IsChecked=$true;Invoke-PanelClick $ui.AllProjects
    Assert-Panel (-not $s.selected.Count -and $s.calls[-1] -eq ('catalog codexall '+$fromCodex)) 'include other projects only after explicit opt-in and clear selection'
    Invoke-PanelClick $ui.CheckVisible
    $ui.AllProjects.IsChecked=$false;Invoke-PanelClick $ui.AllProjects
    Assert-Panel (-not $s.selected.Count -and $s.calls[-1] -eq ('catalog codex '+$fromCodex)) 'switch to workspace only and clear selection'
    $ui.AllProjects.IsChecked=$true;Invoke-PanelClick $ui.AllProjects
   }
   foreach($to in $ui.Target.ItemsSource.Key){
    if($s.target -ne $to){Invoke-PanelClick $ui.CheckVisible;$ui.Target.SelectedValue=$to}
    $window.UpdateLayout()
    $from=if($origin -eq 'codex'){'codexall'}else{$origin}
    Assert-Panel ($s.target -eq $to -and $s.calls[-1] -eq ('catalog '+$from+' '+$to) -and $s.selected.Count -eq 0 -and $ui.Target.ActualWidth -ge 150 -and $ui.Rows.ActualHeight -gt 20) ('catalog and layout '+$origin+' to '+$to)
    if($to -ne 'codex' -or -not $agentAuto[$origin]){
     $before=$s.calls.Count;Invoke-PanelClick $ui.Auto
     if($s.calls.Count -ne $before -or $ui.ModeSwitch.IsEnabled -or $ui.ModePanel.IsVisible){throw 'Unexpected auto option'}
    }elseif(-not $ui.ModePanel.IsVisible -or -not $ui.ModeSwitch.IsEnabled){throw 'No automatic control for Codex'}
    Invoke-PanelClick $ui.CheckVisible;Invoke-PanelClick $ui.Import
    $directions[$origin+'>'+$to]=$true
    Assert-Panel ($s.calls[-2] -match ('^select '+$from+' [a-f0-9,]+ '+$to+'$') -and -not $s.selected.Count) ('selection '+$origin+' to '+$to)
    if($to -ne 'codex' -and (-not $ui.Results.IsEnabled -or $s.lastCopies.Count -ne 3 -or $s.lastCopies[0].App -ne $agentNames[$to])){throw 'Incorrect result destination'}
   }
  }
  $sourceButtons[$firstSource].IsChecked=$true
  $sourceButtons['codex'].IsChecked=$true
  Assert-Panel (-not $ui.AllProjects.IsChecked -and $s.calls[-1] -eq ('catalog codex '+$fromCodex)) 'switching sources resets the cross-project opt-in'
  Show-PanelCopies
  $before=$s.calls.Count
  foreach($index in 1..201){$s.selected[$index.ToString('x64')]=$true}
  Update-PanelCounter;Invoke-PanelClick $ui.Import
  Assert-Panel ($s.calls.Count -eq $before+3 -and $s.calls[-3].Split(',').Count -eq 200 -and $s.calls[-2].Split(',').Count -eq 1 -and $s.lastCopies.Count -eq 201 -and $s.selected.Count -eq 0) 'group 201 selections as 200 and 1, combine results'
  Set-PanelBusy $true
  Assert-Panel (-not ($ui.Target.IsEnabled -or $ui.AllProjects.IsEnabled -or $ui.Sources.IsEnabled -or $ui.Results.IsEnabled)) 'lock navigation while processing'
  Set-PanelBusy $false
  $expectedRoutes = $count*($count-1)
  Assert-Panel ($directions.Count -eq $expectedRoutes -and $s.fake[$firstSource] -eq $agentAuto[$firstSource]) (''+$count+' agents, all '+$expectedRoutes+' directions and preserved background settings')
  Assert-Panel ($s.calls.Count -gt 1 -and $null -eq $s.process) 'all commands mocked'
 }finally{$window.Close()}
 return
}
$window.Add_ContentRendered({if(-not $s.loaded -and -not $s.busy){Start-PanelRequest 'catalog'}})
[void]$window.ShowDialog()
}

if (-not $DemoPath -or $runChecks) {
 $registry = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'agents.json') -Raw -Encoding UTF8 | ConvertFrom-Json
 Invoke-BridgePanel $registry
 if ($runChecks) {
  # Exercise the documented add-on in both states without touching the on-disk registry.
  $example = $registry.agents | Where-Object { $_.id -eq 'sample-json' } | Select-Object -First 1
  if ($example -and $example.PSObject.Properties['enabled'] -and ($example.enabled -eq $false -or @($registry.agents | Where-Object { $_.enabled -ne $false }).Count -gt 2)) {
   $example.enabled = -not $example.enabled
   Invoke-BridgePanel $registry
  }
 }
}
if ($DemoPath) {
 # Avoid rendering private labels even when the local registry has been customized.
 $demoRegistry = @'
{"version":1,"agents":[
 {"id":"dsh","label":"DSH","auto":true},
 {"id":"codex","label":"Codex","auto":false},
 {"id":"claude","label":"Claude Code","auto":true},
 {"id":"gemini","label":"Gemini CLI","auto":true},
 {"id":"pi","label":"Pi","auto":true}
]}
'@ | ConvertFrom-Json
 Invoke-BridgePanel $demoRegistry -RenderDemo
}
